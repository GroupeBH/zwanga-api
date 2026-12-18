import { Injectable, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { CreditStore } from '../shared/credit.store';
import type { ContractRow } from '../shared/credit.rows';

export interface RefundReviewRow {
  id: string;
  creditId: string;
  openedBy: string;
  source: string;
  reason: string;
  status: 'open' | 'proposed' | 'approved_pending_execution';
  revision: number;
  proposalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export interface RefundSnapshot {
  status: string;
  deliveryState: string;
  principalMinor: string;
  paidMinor: string;
  depositPaidMinor: string;
  remainingMinor: string;
  borrowerPaidMinor: string;
  journalCount: string;
  entryCount: string;
  scheduleVersion: number;
}
export interface RefundProposalRow {
  id: string;
  reviewId: string;
  proposedBy: string;
  refundMinor: string;
  debtReliefMinor: string;
  currency: string;
  reason: string;
  snapshot: RefundSnapshot;
  createdAt: Date;
}

@Injectable()
export class CreditRefundReviewRepository {
  constructor(private readonly store: CreditStore) {}

  async get(m: EntityManager, id: string, lock = false) {
    const [row] = await m.query<RefundReviewRow[]>(
      `SELECT * FROM pro_credit_refund_reviews WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`,
      [id],
    );
    if (!row) throw new NotFoundException('Dossier de revue introuvable.');
    return row;
  }

  /** Caller owns the contract lock. A return and its review commit together. */
  async open(
    m: EntityManager,
    c: ContractRow,
    actorId: string,
    reason: string,
    source: 'execution' | 'backfill',
  ) {
    const [created] = await m.query<RefundReviewRow[]>(
      `INSERT INTO pro_credit_refund_reviews("creditId","openedBy",reason,source)
       VALUES($1,$2,$3,$4) ON CONFLICT("creditId") DO NOTHING RETURNING *`,
      [c.id, actorId, reason, source],
    );
    if (created) {
      await this.store.audit(
        m,
        actorId,
        'refund_review_opened',
        { reviewId: created.id, source, reason },
        c.id,
      );
      await this.alert(m, created, `opened:${created.id}`);
      return created;
    }
    const [existing] = await m.query<RefundReviewRow[]>(
      'SELECT * FROM pro_credit_refund_reviews WHERE "creditId"=$1',
      [c.id],
    );
    return existing;
  }

  async alert(m: EntityManager, r: RefundReviewRow, event: string) {
    // Global finance recipients only; no supplier grant grants access to this queue.
    // The durable queue remains visible even when no enabled recipient exists.
    await m.query(
      `INSERT INTO notifications("userId","eventKey",title,body,data,"fcmToken","isAutomatic",status,"errorMessage")
      SELECT u.id,'pro:refund-review:'||$1||':'||u.id,'Zwanga Pro — revue financière',
        'Un dossier de retour ou de refus attend un traitement financier.',
        jsonb_build_object('type','zwanga_pro_refund_review','reviewId',$2::text,'creditId',$3::text),'',false,'pending',NULL
      FROM users u WHERE u."isActive" AND u.status NOT IN ('inactive','suspended')
        AND u.id<>(SELECT "driverId" FROM asset_credits WHERE id=$3::uuid)
        AND (u.role='super_admin' OR EXISTS(SELECT 1 FROM pro_credit_grants g
          WHERE g."userId"=u.id AND g.enabled AND g."organizationId" IS NULL AND g.role IN ('manager','accountant')))
      ON CONFLICT("eventKey") DO NOTHING`,
      [event, r.id, r.creditId],
    );
  }

  async snapshot(m: EntityManager, c: ContractRow): Promise<RefundSnapshot> {
    const [counts] = await m.query<
      { journalCount: string; entryCount: string; borrowerPaidMinor: string }[]
    >(
      `SELECT count(*)::text AS "journalCount",
        (SELECT count(*)::text FROM asset_credit_entries WHERE "creditId"=$1) AS "entryCount",
        greatest(0,coalesce(sum(CASE
          WHEN "debitAccount" IN ('wallet_clearing','driver_payable')
            AND "creditAccount" IN ('deposit_liability','prepayment_liability','credit_receivable') THEN "amountMinor"
          WHEN "creditAccount" IN ('wallet_clearing','driver_payable')
            AND "debitAccount" IN ('deposit_liability','prepayment_liability','credit_receivable') THEN -"amountMinor"
          ELSE 0 END),0))::text AS "borrowerPaidMinor"
        FROM pro_credit_journals WHERE "creditId"=$1`,
      [c.id],
    );
    return {
      status: c.status,
      deliveryState: c.deliveryState,
      principalMinor: c.principalMinor,
      paidMinor: c.paidMinor,
      depositPaidMinor: c.depositPaidMinor,
      remainingMinor: (
        BigInt(c.principalMinor) - BigInt(c.paidMinor)
      ).toString(),
      scheduleVersion: c.scheduleVersion,
      ...counts,
    };
  }

  async proposal(m: EntityManager, id: string) {
    const [p] = await m.query<RefundProposalRow[]>(
      'SELECT * FROM pro_credit_refund_proposals WHERE id=$1',
      [id],
    );
    if (!p) throw new NotFoundException('Proposition introuvable.');
    return p;
  }
}
