import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { PaymentsService } from './payments.service';

@Injectable()
export class PaymentReconciliationService {
  private readonly logger = new Logger(PaymentReconciliationService.name);
  private running = false;
  constructor(
    private readonly source: DataSource,
    private readonly payments: PaymentsService,
  ) {}

  @Cron('*/10 * * * * *', { waitForCompletion: true })
  async reconcile(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.runBatch();
    } finally {
      this.running = false;
    }
  }

  private async runBatch(): Promise<void> {
    const lease = randomUUID();
    // Claim in one short statement; never hold DB locks during a provider call.
    // TypeORM's PostgreSQL UPDATE result is [returnedRows, affectedRowCount].
    const [jobs]: [
      Array<{
        paymentId: string;
        attempts: number;
        revision: number;
        createdAt: Date;
        provider: string;
        orderNumber: string | null;
      }>,
      number,
    ] = await this.source.query(
      `
      WITH flex AS (
        SELECT j."paymentId", p.provider, p."orderNumber" FROM payment_settlement_jobs j
        JOIN payment_transactions p ON p.id = j."paymentId"
        WHERE p.provider = 'flexpay' AND j."completedAt" IS NULL AND j."reviewRequiredAt" IS NULL
          AND j."nextAttemptAt" <= now() AND (j."leaseUntil" IS NULL OR j."leaseUntil" < now())
        ORDER BY j."nextAttemptAt", j."paymentId" LIMIT 3 FOR UPDATE OF j SKIP LOCKED
      ), pawa AS (
        SELECT j."paymentId", p.provider, p."orderNumber" FROM payment_settlement_jobs j
        JOIN payment_transactions p ON p.id = j."paymentId"
        WHERE p.provider = 'pawapay' AND j."completedAt" IS NULL AND j."reviewRequiredAt" IS NULL
          AND j."nextAttemptAt" <= now() AND (j."leaseUntil" IS NULL OR j."leaseUntil" < now())
        ORDER BY j."nextAttemptAt", j."paymentId" LIMIT 2 FOR UPDATE OF j SKIP LOCKED
      ), due AS (
        SELECT * FROM flex UNION ALL SELECT * FROM pawa
      )
      UPDATE payment_settlement_jobs j SET "leaseToken" = $1,
        "leaseUntil" = now() + interval '15 minutes', attempts = j.attempts + 1
      FROM due WHERE j."paymentId" = due."paymentId"
      RETURNING j."paymentId", j.attempts, j.revision, j."createdAt", due.provider, due."orderNumber"`,
      [lease],
    );

    // One lane per provider: a FlexPay backlog cannot consume PawaPay's claims.
    // Five claims per ten seconds bound provider traffic and DB pool usage.
    await Promise.all(
      ['flexpay', 'pawapay'].map(async (provider) => {
        for (const job of jobs.filter((item) => item.provider === provider)) {
          let completed = false;
          let errorCode: string | null = null;
          try {
            // A process may have died after its twelfth claim, before the ACK.
            // Do not perform another provider request when that lease expires.
            if (job.attempts <= 12)
              completed = await this.payments.reconcilePayment(job.paymentId);
            else errorCode = 'RETRY_LIMIT_REACHED';
          } catch {
            // Provider bodies can contain personal data: do not persist/log them here.
            errorCode = 'VERIFICATION_OR_SETTLEMENT_FAILED';
          }
          const delaySeconds = Math.min(
            60 * 2 ** Math.min(job.attempts, 9),
            900,
          );
          const reviewReason = completed
            ? null
            : !job.orderNumber &&
                Date.now() - new Date(job.createdAt).getTime() >= 900_000
              ? 'MISSING_PROVIDER_ORDER'
              : job.attempts >= 12
                ? 'RETRY_LIMIT_REACHED'
                : null;
          // A callback received during settlement must not be acknowledged by stale work.
          try {
            const [acknowledged]: [
              Array<{ reviewRequiredAt: Date | null }>,
              number,
            ] = await this.source.query(
              `UPDATE payment_settlement_jobs SET
        "completedAt" = CASE WHEN $3 AND revision = $6 THEN now() ELSE NULL END,
        "nextAttemptAt" = CASE WHEN revision <> $6 THEN LEAST("nextAttemptAt", now() + interval '1 minute')
          ELSE now() + $4::double precision * interval '1 second' END,
        "lastError" = CASE WHEN revision = $6 THEN $5 ELSE NULL END,
        "reviewRequiredAt" = CASE WHEN revision = $6 AND $7::text IS NOT NULL THEN now() ELSE "reviewRequiredAt" END,
        "reviewReason" = CASE WHEN revision = $6 AND $7::text IS NOT NULL THEN $7 ELSE "reviewReason" END,
        "leaseToken" = NULL, "leaseUntil" = NULL
        WHERE "paymentId" = $1 AND "leaseToken" = $2
        RETURNING "reviewRequiredAt"`,
              [
                job.paymentId,
                lease,
                completed,
                delaySeconds,
                errorCode,
                job.revision,
                reviewReason,
              ],
            );
            if (
              acknowledged.some((row) => row.reviewRequiredAt) &&
              reviewReason
            )
              this.logger.warn(
                `PAYMENT_REVIEW_REQUIRED paymentId=${job.paymentId}, reason=${reviewReason}`,
              );
          } catch {
            // Other claimed jobs must still run. This lease expires for safe retry.
            this.logger.warn(
              `Payment recovery acknowledgement deferred: paymentId=${job.paymentId}`,
            );
          }
          if (
            !completed &&
            (errorCode ||
              Date.now() - new Date(job.createdAt).getTime() > 900_000)
          ) {
            this.logger.warn(
              `Payment reconciliation pending: paymentId=${job.paymentId}, attempt=${job.attempts}, reason=${errorCode ?? 'PROVIDER_PENDING'}`,
            );
          }
        }
      }),
    );
  }
}
