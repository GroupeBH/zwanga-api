import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import type { EntityManager } from 'typeorm';
import { CreditStore, type CreditActor } from '../shared/credit.store';
import { CreditPageDto } from '../shared/credit.dto';
import {
  CreditRefundReviewRepository,
  type RefundProposalRow,
  type RefundReviewRow,
} from './credit-refund-review.repository';
import {
  DecideCreditRefundDto,
  OpenCreditRefundReviewDto,
  ProposeCreditRefundDto,
} from './credit-refund-review.dto';
import {
  assertReviewAmounts,
  reviewReason,
} from './credit-refund-review.policy';

const READ = ['manager', 'accountant', 'auditor'];
const WRITE = ['manager', 'accountant'];

@Injectable()
export class CreditRefundReviewsService {
  constructor(
    private readonly store: CreditStore,
    private readonly repository: CreditRefundReviewRepository,
  ) {}

  private async lockedCredit(m: EntityManager, id: string, actor: CreditActor) {
    const owner = await this.store.contract(m, id);
    // Same order as collection and wallet repayments; no provider call in the transaction.
    await this.store.driverLock(m, owner.driverId);
    await this.store.creditLock(m, owner.driverId);
    const c = await this.store.contract(m, id, undefined, true);
    // A role may have been revoked while waiting behind repayment/return locks.
    await this.store.authorize(m, actor, WRITE);
    if (!['returned', 'rejected'].includes(c.deliveryState))
      throw new ConflictException(
        'La livraison doit être retournée ou refusée.',
      );
    return c;
  }

  private async mutation<T>(
    actor: CreditActor,
    dto: OpenCreditRefundReviewDto,
    action: string,
    payload: unknown,
    run: (m: EntityManager) => Promise<T>,
  ) {
    reviewReason(dto.reason);
    // Saved idempotency results must not bypass a revoked finance grant.
    await this.store.read((m) => this.store.authorize(m, actor, WRITE));
    return this.store.mutation(
      actor.userId,
      dto.mutationId,
      action,
      payload,
      async (m) => {
        await this.store.authorize(m, actor, WRITE);
        return run(m);
      },
    );
  }

  open(actor: CreditActor, creditId: string, dto: OpenCreditRefundReviewDto) {
    return this.mutation(
      actor,
      dto,
      'refund_review_backfill',
      { creditId, ...dto },
      async (m) => {
        const c = await this.lockedCredit(m, creditId, actor);
        if (c.driverId === actor.userId)
          throw new ConflictException(
            'Un responsable distinct du bénéficiaire est requis.',
          );
        return this.view(
          await this.repository.open(
            m,
            c,
            actor.userId,
            reviewReason(dto.reason),
            'backfill',
          ),
        );
      },
    );
  }

  propose(actor: CreditActor, id: string, dto: ProposeCreditRefundDto) {
    return this.mutation(
      actor,
      dto,
      'refund_review_propose',
      { id, ...dto },
      async (m) => {
        const owner = await this.repository.get(m, id);
        const c = await this.lockedCredit(m, owner.creditId, actor);
        const r = await this.repository.get(m, id, true);
        if (!['open', 'proposed'].includes(r.status))
          throw new ConflictException('Une décision approuvée ne peut pas être remplacée par une nouvelle proposition.');
        if (c.driverId === actor.userId || r.revision !== dto.expectedRevision)
          throw new ConflictException(
            'Dossier modifié ou proposition pour son propre compte interdite.',
          );
        const snapshot = await this.repository.snapshot(m, c);
        assertReviewAmounts(
          dto.refundMinor,
          dto.debtReliefMinor,
          snapshot.borrowerPaidMinor,
          snapshot.remainingMinor,
        );
        const [p] = await m.query<RefundProposalRow[]>(
          `INSERT INTO pro_credit_refund_proposals
        ("reviewId","proposedBy","refundMinor","debtReliefMinor",reason,snapshot)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
          [
            id,
            actor.userId,
            dto.refundMinor,
            dto.debtReliefMinor,
            reviewReason(dto.reason),
            JSON.stringify(snapshot),
          ],
        );
        // Only an unapproved proposal can be superseded. Approved decisions
        // remain frozen until a separately authorized reopening workflow exists.
        const [updated] = await m.query<RefundReviewRow[]>(
          `WITH changed AS (UPDATE pro_credit_refund_reviews
        SET status='proposed',"proposalId"=$2,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING *) SELECT * FROM changed`,
          [id, p.id],
        );
        await this.store.audit(
          m,
          actor.userId,
          'refund_review_proposed',
          { reviewId: id, proposalId: p.id, revision: updated.revision },
          c.id,
        );
        await this.repository.alert(m, updated, `proposed:${p.id}`);
        return this.view(updated);
      },
    );
  }

  decide(actor: CreditActor, id: string, dto: DecideCreditRefundDto) {
    return this.mutation(
      actor,
      dto,
      'refund_review_decide',
      { id, ...dto },
      async (m) => {
        const owner = await this.repository.get(m, id);
        const c = await this.lockedCredit(m, owner.creditId, actor);
        const r = await this.repository.get(m, id, true);
        if (
          r.status !== 'proposed' ||
          r.revision !== dto.expectedRevision ||
          r.proposalId !== dto.proposalId
        )
          throw new ConflictException(
            'Cette proposition a changé ou a déjà été arbitrée.',
          );
        const p = await this.repository.proposal(m, dto.proposalId);
        if ([p.proposedBy, r.openedBy, c.driverId].includes(actor.userId))
          throw new ConflictException(
            'La décision exige un second responsable indépendant.',
          );
        if (dto.decision === 'approve') {
          // Do not approve an obsolete balance, even if a reversal has returned it to the same net amount.
          const snapshot = await this.repository.snapshot(m, c);
          if (!isDeepStrictEqual(snapshot, p.snapshot))
            throw new ConflictException(
              'Les données financières ont changé. Créez une nouvelle proposition.',
            );
          await this.store.authorize(
            m,
            { userId: p.proposedBy, role: '' },
            WRITE,
          );
          assertReviewAmounts(
            p.refundMinor,
            p.debtReliefMinor,
            snapshot.borrowerPaidMinor,
            snapshot.remainingMinor,
          );
        }
        await m.query(
          `INSERT INTO pro_credit_refund_decisions("proposalId","decidedBy",decision,reason)
        VALUES($1,$2,$3,$4)`,
          [p.id, actor.userId, dto.decision, reviewReason(dto.reason)],
        );
        const [updated] = await m.query<RefundReviewRow[]>(
          `WITH changed AS (UPDATE pro_credit_refund_reviews SET
        status=$2,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING *) SELECT * FROM changed`,
          [
            id,
            dto.decision === 'approve' ? 'approved_pending_execution' : 'open',
          ],
        );
        await this.store.audit(
          m,
          actor.userId,
          'refund_review_decided',
          {
            reviewId: id,
            proposalId: p.id,
            decision: dto.decision,
            financialExecution: false,
          },
          c.id,
        );
        await this.repository.alert(m, updated, `decided:${p.id}`);
        // Approval is not a payment receipt. Keep the hold and the outstanding case visible.
        return { ...this.view(updated), financialExecution: false };
      },
    );
  }

  list(actor: CreditActor, page: CreditPageDto) {
    return this.store.read(async (m) => {
      await this.store.authorize(m, actor, READ);
      const rows = await m.query<RefundReviewRow[]>(
        `SELECT * FROM pro_credit_refund_reviews
        WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT $2`,
        [page.after ?? null, page.limit + 1],
      );
      return this.page(
        rows.map((r) => this.view(r)),
        page.limit,
      );
    });
  }

  backlog(actor: CreditActor, page: CreditPageDto) {
    return this.store.read(async (m) => {
      await this.store.authorize(m, actor, READ);
      const rows = await m.query<{ id: string; deliveryState: string }[]>(
        `SELECT p."creditId" AS id,p."deliveryState"
        FROM pro_credit_contracts p WHERE p."deliveryState" IN ('returned','rejected')
          AND ($1::uuid IS NULL OR p."creditId">$1)
          AND NOT EXISTS(SELECT 1 FROM pro_credit_refund_reviews r WHERE r."creditId"=p."creditId")
        ORDER BY p."creditId" LIMIT $2`,
        [page.after ?? null, page.limit + 1],
      );
      return this.page(rows, page.limit);
    });
  }

  detail(actor: CreditActor, id: string) {
    return this.store.read(async (m) => {
      await this.store.authorize(m, actor, READ);
      const review = await this.repository.get(m, id);
      const c = await this.store.contract(m, review.creditId);
      const snapshot = await this.repository.snapshot(m, c);
      const proposal = review.proposalId
        ? await this.repository.proposal(m, review.proposalId)
        : null;
      const [decision] = proposal
        ? await m.query<
            {
              decidedBy: string;
              decision: string;
              reason: string;
              createdAt: Date;
            }[]
          >(
            'SELECT "decidedBy",decision,reason,"createdAt" FROM pro_credit_refund_decisions WHERE "proposalId"=$1',
            [proposal.id],
          )
        : [];
      const proposalStale = proposal
        ? !isDeepStrictEqual(proposal.snapshot, snapshot)
        : false;
      const canWrite = await this.mayWrite(m, actor);
      const canPropose = canWrite && c.driverId !== actor.userId &&
        ['open', 'proposed'].includes(review.status);
      const canDecide =
        canPropose &&
        review.status === 'proposed' &&
        !!proposal &&
        ![review.openedBy, proposal.proposedBy].includes(actor.userId);
      // UX hints only: mutation endpoints recheck all permissions and balances under locks.
      const canApprove =
        canDecide &&
        !proposalStale &&
        (await this.mayWrite(m, { userId: proposal.proposedBy, role: '' }));
      return {
        review: this.view(review),
        snapshot,
        proposal,
        decision: decision ?? null,
        proposalStale,
        permissions: { canPropose, canReject: canDecide, canApprove },
        financialExecution: false,
      };
    });
  }

  history(actor: CreditActor, id: string, page: CreditPageDto) {
    return this.store.read(async (m) => {
      await this.store.authorize(m, actor, READ);
      await this.repository.get(m, id);
      const rows = await m.query<RefundProposalRow[]>(
        `SELECT p.*,d.decision,d."decidedBy",d.reason AS "decisionReason",d."createdAt" AS "decidedAt"
        FROM pro_credit_refund_proposals p LEFT JOIN pro_credit_refund_decisions d ON d."proposalId"=p.id
        WHERE p."reviewId"=$1 AND ($2::uuid IS NULL OR p.id>$2) ORDER BY p.id LIMIT $3`,
        [id, page.after ?? null, page.limit + 1],
      );
      return this.page(rows, page.limit);
    });
  }

  private view(r: RefundReviewRow) {
    return {
      ...r,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  private async mayWrite(m: EntityManager, actor: CreditActor) {
    try {
      await this.store.authorize(m, actor, WRITE);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  private page<T extends { id: string }>(rows: T[], limit: number) {
    return {
      items: rows.slice(0, limit),
      nextCursor: rows.length > limit ? rows[limit - 1].id : null,
    };
  }
}
