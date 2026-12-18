import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class PaymentReviewRepository {
  constructor(private readonly source: DataSource) {}

  async list(page: number, limit: number) {
    // Projection deliberately excludes phone, provider payloads and credentials.
    const items: Array<Record<string, unknown>> = await this.source.query(
      `SELECT j."paymentId", j."reviewRequiredAt", j."reviewReason", j.attempts, j.revision,
        p.provider, p.purpose, p.status, p.amount, p.currency, p.reference, p."orderNumber"
       FROM payment_settlement_jobs j JOIN payment_transactions p ON p.id = j."paymentId"
       WHERE j."reviewRequiredAt" IS NOT NULL
       ORDER BY j."reviewRequiredAt", j."paymentId" LIMIT $1 OFFSET $2`,
      [limit, (page - 1) * limit],
    );
    return { items, page, limit };
  }

  /** A revision checked by the operator prevents reopening a newer review. */
  async resume(
    paymentId: string,
    revision: number,
    actorId: string,
  ): Promise<void> {
    await this.source.transaction(async (manager) => {
      const [job]: Array<{
        revision: number;
        reviewRequiredAt: Date | null;
        active: boolean;
      }> = await manager.query(
        `SELECT revision, "reviewRequiredAt", ("leaseUntil" > now()) AS active
          FROM payment_settlement_jobs WHERE "paymentId" = $1 FOR UPDATE`,
        [paymentId],
      );
      if (!job)
        throw new NotFoundException('Dossier de rapprochement introuvable');
      if (job.revision !== revision || !job.reviewRequiredAt || job.active) {
        throw new ConflictException(
          'Dossier modifié ou déjà en traitement ; actualisez la revue',
        );
      }
      await manager.query(
        `UPDATE payment_settlement_jobs SET revision = revision + 1,
        "nextAttemptAt" = now(), "completedAt" = NULL, "lastError" = NULL,
        "leaseUntil" = NULL, "leaseToken" = NULL WHERE "paymentId" = $1`,
        [paymentId],
      );
      await manager.query(
        `INSERT INTO payment_reconciliation_review_events
        ("paymentId", revision, action, "actorId") VALUES ($1, $2, 'resumed', $3)`,
        [paymentId, revision + 1, actorId],
      );
    });
  }
}
