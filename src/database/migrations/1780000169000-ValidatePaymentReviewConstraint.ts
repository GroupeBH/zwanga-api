import { MigrationInterface, QueryRunner } from 'typeorm';

/** Must run in its own transaction (migrationsTransactionMode: 'each'). */
export class ValidatePaymentReviewConstraint1780000169000 implements MigrationInterface {
  name = 'ValidatePaymentReviewConstraint1780000169000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Payment review validation requires a transaction');
    await runner.query("SET LOCAL lock_timeout = '5s'");
    await runner.query("SET LOCAL statement_timeout = '30s'");
    // SHARE UPDATE EXCLUSIVE allows ordinary payment INSERT/UPDATE statements.
    await runner.query('ALTER TABLE payment_settlement_jobs VALIDATE CONSTRAINT "CHK_payment_review_reason"');
  }

  async down(): Promise<void> {
    throw new Error('Forward-only payment review validation; preserve the financial constraint');
  }
}
