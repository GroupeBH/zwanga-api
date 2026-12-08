import { MigrationInterface, QueryRunner } from 'typeorm';

export class DiditAdminReview1780000156000 implements MigrationInterface {
  name = 'DiditAdminReview1780000156000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('KYC review migration requires a transaction');
    await runner.query("SET LOCAL lock_timeout='5s'");
    await runner.query("SET LOCAL statement_timeout='15s'");
    await runner.query(`CREATE TABLE kyc_admin_decisions (
      id uuid PRIMARY KEY, "kycId" uuid REFERENCES kyc_documents(id) ON DELETE SET NULL,
      "userId" uuid REFERENCES users(id) ON DELETE SET NULL,
      "adminId" uuid REFERENCES users(id) ON DELETE SET NULL,
      "sessionId" uuid NOT NULL, approved boolean NOT NULL, reason varchar(1000) NOT NULL,
      fingerprint varchar(64) NOT NULL, "reviewVersion" varchar(64) NOT NULL,
      state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','processing','synced','blocked','cancelled')),
      attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0), "errorCode" text,
      "leaseToken" uuid, "leaseUntil" timestamptz, "nextAttemptAt" timestamptz NOT NULL DEFAULT now(),
      "createdAt" timestamptz NOT NULL DEFAULT now(), "completedAt" timestamptz,
      "providerAttemptedAt" timestamptz,
      CHECK(length(trim(reason))>=10)
    );
    CREATE UNIQUE INDEX kyc_admin_decisions_one_open ON kyc_admin_decisions("kycId") WHERE state IN ('pending','processing','blocked');
    CREATE INDEX kyc_admin_decisions_due ON kyc_admin_decisions("nextAttemptAt",id) WHERE state IN ('pending','processing');
    CREATE INDEX kyc_admin_decisions_history ON kyc_admin_decisions("kycId","createdAt" DESC);
    CREATE TABLE kyc_admin_review_access (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      "kycId" uuid REFERENCES kyc_documents(id) ON DELETE SET NULL,
      "adminId" uuid REFERENCES users(id) ON DELETE SET NULL,
      action text NOT NULL CHECK(action IN ('read','file')), "createdAt" timestamptz NOT NULL DEFAULT now()
    );`);
  }
  async down(): Promise<void> {
    throw new Error(
      'Preserve KYC decisions and audit; use an explicit forward migration.',
    );
  }
}
