import {
  Injectable,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'crypto';
import {
  KycDocument,
  KycProvider,
  KycStatus,
} from '../../users/entities/kyc-document.entity';
import { User, UserStatus } from '../../users/entities/user.entity';
import { isAdminRole } from '../../users/user-role.policy';
import { activateRequestedDriver } from '../../users/driver-activation';
import { KycEvidenceRepository } from '../../users/kyc-evidence/kyc-evidence.repository';
import {
  decisionFingerprint,
  localReviewVersion,
  ReviewDecisionInput,
} from './didit-review.policy';

export interface ReviewOperation {
  id: string;
  kycId: string;
  userId: string;
  adminId: string;
  sessionId: string;
  approved: boolean;
  reason: string;
  reviewVersion: string;
  fingerprint: string;
  state: 'pending' | 'processing' | 'synced' | 'blocked' | 'cancelled';
  attempts: number;
  errorCode: string | null;
  leaseToken: string | null;
  leaseUntil: Date | null;
  createdAt: Date;
  providerAttemptedAt: Date | null;
}
@Injectable()
export class KycReviewRepository {
  constructor(
    private readonly db: DataSource,
    private readonly evidence: KycEvidenceRepository,
  ) {}
  async document(id: string) {
    if (!id) throw new NotFoundException('Dossier Didit introuvable.');
    const kyc = await this.db
      .getRepository(KycDocument)
      .findOne({ where: { id }, relations: ['user'] });
    if (!kyc || kyc.provider !== KycProvider.DIDIT || !kyc.diditSessionId)
      throw new NotFoundException('Dossier Didit introuvable.');
    return kyc;
  }
  async assertCurrent(kyc: KycDocument, adminId: string) {
    if (!adminId) throw new ForbiddenException();
    const latest = await this.db.getRepository(KycDocument).findOne({
      where: { userId: kyc.userId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    const actor = await this.db.getRepository(User).findOneBy({ id: adminId });
    if (
      !actor?.isActive ||
      !isAdminRole(actor.role) ||
      [UserStatus.INACTIVE, UserStatus.SUSPENDED].includes(actor.status)
    )
      throw new ForbiddenException();
    if (
      latest?.id !== kyc.id ||
      !kyc.user?.isActive ||
      kyc.user.status === UserStatus.INACTIVE
    )
      throw new ConflictException('Dossier remplacé ou compte supprimé.');
  }
  async archive(kyc: KycDocument) {
    return (
      await this.db.query(
        `SELECT id,"archivedAt",state FROM kyc_evidence_archives
      WHERE "kycId"=$1 AND "userId"=$2 AND "sessionId"=$3 AND "captureKind"='provider'
      AND "objectKey" IS NOT NULL AND ("expiresAt" IS NULL OR "expiresAt">now())
      AND (state IN ('ready','partial') OR ("capturedRevision">0 AND state IN ('pending','processing')))
      ORDER BY "archivedAt" DESC LIMIT 1`,
        [kyc.id, kyc.userId, kyc.diditSessionId],
      )
    )[0];
  }
  async operation(id: string): Promise<ReviewOperation | undefined> {
    return (
      await this.db.query('SELECT * FROM kyc_admin_decisions WHERE id=$1', [id])
    )[0];
  }
  async history(kycId: string) {
    return this.db.query(
      `SELECT id,approved,reason,state,"errorCode","adminId","createdAt","completedAt" FROM kyc_admin_decisions WHERE "kycId"=$1 ORDER BY "createdAt" DESC LIMIT 20`,
      [kycId],
    );
  }
  async audit(kycId: string, adminId: string, action: 'read' | 'file') {
    await this.db.query(
      'INSERT INTO kyc_admin_review_access ("kycId","adminId",action) VALUES ($1,$2,$3)',
      [kycId, adminId, action],
    );
  }
  private async lock(
    manager: EntityManager,
    kyc: Pick<KycDocument, 'id' | 'userId'>,
  ) {
    const user = await manager.getRepository(User).findOne({
      where: { id: kyc.userId },
      lock: { mode: 'pessimistic_write' },
    });
    const current = await manager
      .getRepository(KycDocument)
      .findOne({ where: { id: kyc.id }, lock: { mode: 'pessimistic_write' } });
    const latest = await manager.getRepository(KycDocument).findOne({
      where: { userId: kyc.userId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    if (
      !user ||
      !current ||
      current.provider !== KycProvider.DIDIT ||
      latest?.id !== current.id
    )
      throw new ConflictException('Un nouveau dossier doit être examiné.');
    return { user, current };
  }
  async begin(
    kyc: KycDocument,
    adminId: string,
    input: ReviewDecisionInput,
  ): Promise<ReviewOperation> {
    return this.db.transaction(async (m) => {
      const { current, user } = await this.lock(m, kyc);
      if (!user.isActive || user.status === UserStatus.INACTIVE)
        throw new ConflictException('Compte supprimé.');
      const actor = await m.getRepository(User).findOneBy({ id: adminId });
      if (
        !actor?.isActive ||
        !isAdminRole(actor.role) ||
        [UserStatus.INACTIVE, UserStatus.SUSPENDED].includes(actor.status)
      )
        throw new ForbiddenException();
      const [existing] = await m.query(
        'SELECT * FROM kyc_admin_decisions WHERE id=$1',
        [input.operationId],
      );
      const fingerprint = decisionFingerprint(input, kyc.id, adminId);
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          throw new ConflictException(
            'Cette opération correspond à une autre décision.',
          );
        return existing;
      }
      if (localReviewVersion({ ...current, user }) !== localReviewVersion(kyc))
        throw new ConflictException(
          'Le dossier a changé. Actualisez-le avant de décider.',
        );
      const [active] = await m.query(
        `SELECT id FROM kyc_admin_decisions WHERE "kycId"=$1 AND state IN ('pending','processing','blocked')`,
        [kyc.id],
      );
      if (active)
        throw new ConflictException(
          'Une décision est déjà en cours. Consultez son état et reprenez-la si nécessaire.',
        );
      const [row] = await m.query(
        `INSERT INTO kyc_admin_decisions(id,"kycId","userId","adminId","sessionId",approved,reason,fingerprint,"reviewVersion")
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [
          input.operationId,
          kyc.id,
          kyc.userId,
          adminId,
          kyc.diditSessionId,
          input.approved,
          input.reason,
          fingerprint,
          input.reviewVersion,
        ],
      );
      return row;
    });
  }
  async claim(id: string): Promise<ReviewOperation | undefined> {
    // One short atomic lease; no database connection is kept during Didit calls.
    return (
      await this.db.query(
        `WITH claimed AS (UPDATE kyc_admin_decisions SET state='processing',attempts=attempts+1,
      "leaseToken"=$2,"leaseUntil"=now()+interval '2 minutes'
      WHERE id=$1 AND state IN ('pending','processing') AND attempts<8
      AND "nextAttemptAt"<=now() AND ("leaseUntil" IS NULL OR "leaseUntil"<now())
      RETURNING *) SELECT * FROM claimed`,
        [id, randomUUID()],
      )
    )[0];
  }
  async markProviderAttempt(op: ReviewOperation) {
    const rows = await this.db.query(
      `WITH changed AS (UPDATE kyc_admin_decisions SET "providerAttemptedAt"=COALESCE("providerAttemptedAt",now())
      WHERE id=$1 AND "leaseToken"=$2 AND "leaseUntil">now() RETURNING id) SELECT id FROM changed`,
      [op.id, op.leaseToken],
    );
    if (rows.length !== 1)
      throw new ConflictException(
        'La reprise de cette décision a été confiée à un autre traitement.',
      );
  }
  async defer(op: ReviewOperation, code: string, retryable: boolean) {
    await this.db.query(
      `UPDATE kyc_admin_decisions SET state=CASE WHEN $3='blocked' AND "providerAttemptedAt" IS NULL THEN 'cancelled' ELSE $3 END,"errorCode"=$4,"leaseToken"=NULL,"leaseUntil"=NULL,"nextAttemptAt"=now()+interval '1 minute'
      WHERE id=$1 AND "leaseToken"=$2`,
      [
        op.id,
        op.leaseToken,
        retryable && op.attempts < 8 ? 'pending' : 'blocked',
        code,
      ],
    );
  }
  async retry(kycId: string, id: string) {
    await this.db.query(
      `UPDATE kyc_admin_decisions SET state='pending',attempts=0,"nextAttemptAt"=now(),"errorCode"=NULL
      WHERE id=$1 AND "kycId"=$2 AND state='blocked' AND ("leaseUntil" IS NULL OR "leaseUntil"<now())`,
      [id, kycId],
    );
  }
  async due(): Promise<string[]> {
    await this.db
      .query(`UPDATE kyc_admin_decisions SET state='blocked',"errorCode"='DIDIT_RETRY_LIMIT',"leaseToken"=NULL,"leaseUntil"=NULL
      WHERE state='processing' AND attempts>=8 AND "leaseUntil"<now()`);
    return (
      await this.db
        .query(`SELECT id FROM kyc_admin_decisions WHERE state IN ('pending','processing') AND attempts<8
      AND "nextAttemptAt"<=now() AND ("leaseUntil" IS NULL OR "leaseUntil"<now()) ORDER BY "nextAttemptAt",id LIMIT 3`)
    ).map((r) => r.id);
  }
  async finish(
    op: ReviewOperation,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.db.transaction(async (m) => {
      const { current, user } = await this.lock(m, {
        id: op.kycId,
        userId: op.userId,
      });
      const actor = op.adminId
        ? await m.getRepository(User).findOneBy({ id: op.adminId })
        : null;
      if (
        !actor?.isActive ||
        !isAdminRole(actor.role) ||
        [UserStatus.INACTIVE, UserStatus.SUSPENDED].includes(actor.status)
      )
        throw new ForbiddenException();
      if (!user.isActive || user.status === UserStatus.INACTIVE)
        throw new ConflictException('Compte supprimé.');
      const [lease] = await m.query(
        'SELECT * FROM kyc_admin_decisions WHERE id=$1 AND "leaseToken"=$2 AND "leaseUntil">now() FOR UPDATE',
        [op.id, op.leaseToken],
      );
      if (!lease || current.diditSessionId !== op.sessionId)
        throw new ConflictException('Le dossier ou son traitement a changé.');
      const desired = op.approved ? KycStatus.APPROVED : KycStatus.REJECTED;
      if (current.status !== desired || !current.reviewedAt)
        current.reviewedAt = new Date(
          Math.max(Date.now(), (current.reviewedAt?.getTime() ?? 0) + 1),
        );
      current.status = desired;
      current.reviewedBy = op.adminId;
      current.rejectionReason = op.approved ? null : op.reason;
      current.diditSessionStatus = op.approved ? 'Approved' : 'Declined';
      current.diditLastSyncedAt = new Date();
      // Internal review notes are kept in the admin-only journal, not user metadata.
      const saved = await m.getRepository(KycDocument).save(current);
      if (
        user.isActive &&
        ![UserStatus.INACTIVE, UserStatus.SUSPENDED].includes(user.status)
      )
        await m.getRepository(User).update(user.id, {
          status: op.approved ? UserStatus.ACTIVE : UserStatus.PENDING_KYC,
        });
      await activateRequestedDriver(m, user.id);
      await this.evidence.enqueue(m, saved, payload);
      await m.query(
        `UPDATE kyc_admin_decisions SET state='synced',"completedAt"=now(),"errorCode"=NULL,"leaseToken"=NULL,"leaseUntil"=NULL WHERE id=$1 AND "leaseToken"=$2`,
        [op.id, op.leaseToken],
      );
    });
  }
}
