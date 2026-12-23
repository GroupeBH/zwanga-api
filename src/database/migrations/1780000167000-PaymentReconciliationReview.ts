import { MigrationInterface, QueryRunner } from 'typeorm';

export class PaymentReconciliationReview1780000167000 implements MigrationInterface {
  name = 'PaymentReconciliationReview1780000167000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Payment review requires a transaction');
    await runner.query("SET LOCAL lock_timeout = '5s'");
    await runner.query("SET LOCAL statement_timeout = '30s'");
    await runner.query(`ALTER TABLE payment_settlement_jobs
      ADD COLUMN "reviewRequiredAt" timestamptz,
      ADD COLUMN "reviewReason" varchar(100),
      ADD CONSTRAINT "CHK_payment_review_reason" CHECK
        (("reviewRequiredAt" IS NULL) = ("reviewReason" IS NULL)) NOT VALID`);
    // New writes are checked immediately. Scan historical rows only in 169000,
    // after this migration commits and releases its ACCESS EXCLUSIVE lock.
    await runner.query(`CREATE TABLE payment_reconciliation_review_events (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      "paymentId" uuid NOT NULL,
      revision integer NOT NULL,
      action varchar(30) NOT NULL CHECK (action IN ('required','reopened','resumed')),
      reason varchar(100), "actorId" uuid,
      "createdAt" timestamptz NOT NULL DEFAULT now()
    )`);
    // The old due index still works. Infinity keeps old application workers from
    // claiming reviewed work during a rolling deploy (including stale ACKs).
    await runner.query(`CREATE FUNCTION zwanga_payment_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.revision <> OLD.revision THEN
          NEW."reviewRequiredAt" := NULL; NEW."reviewReason" := NULL;
          NEW.attempts := 0;
        END IF;
        IF NEW."reviewRequiredAt" IS NOT NULL THEN
          NEW."nextAttemptAt" := 'infinity'::timestamptz;
          NEW."completedAt" := NULL;
        END IF;
        RETURN NEW;
      END $$`);
    await runner.query(`CREATE TRIGGER zwanga_payment_review_guard BEFORE UPDATE ON payment_settlement_jobs
      FOR EACH ROW EXECUTE FUNCTION zwanga_payment_review_guard()`);
    await runner.query(`CREATE FUNCTION zwanga_payment_review_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW."reviewRequiredAt" IS DISTINCT FROM OLD."reviewRequiredAt" THEN
          INSERT INTO payment_reconciliation_review_events ("paymentId", revision, action, reason)
          VALUES (NEW."paymentId", NEW.revision,
            CASE WHEN NEW."reviewRequiredAt" IS NULL THEN 'reopened' ELSE 'required' END,
            COALESCE(NEW."reviewReason", OLD."reviewReason"));
        END IF;
        RETURN NEW;
      END $$`);
    await runner.query(`CREATE TRIGGER zwanga_payment_review_audit AFTER UPDATE ON payment_settlement_jobs
      FOR EACH ROW EXECUTE FUNCTION zwanga_payment_review_audit()`);
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error('Use a forward migration: preserve financial review evidence'),
    );
  }
}
