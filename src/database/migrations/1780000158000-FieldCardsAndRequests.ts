import { MigrationInterface, QueryRunner } from 'typeorm';

export class FieldCardsAndRequests1780000158000 implements MigrationInterface {
  name = 'FieldCardsAndRequests1780000158000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE partner_members
      ADD COLUMN "cardFirstName" varchar(80), ADD COLUMN "cardLastName" varchar(80),
      ADD COLUMN "cardPhoto" text, ADD COLUMN "cardStatus" varchar(10) NOT NULL DEFAULT 'DRAFT',
      ADD COLUMN "cardUpdatedAt" timestamptz, ADD COLUMN "cardUpdatedBy" uuid REFERENCES users(id) ON DELETE SET NULL,
      ADD CONSTRAINT partner_card_status CHECK ("cardStatus" IN ('DRAFT','ACTIVE','REVOKED')),
      ADD CONSTRAINT partner_card_complete CHECK ("cardStatus" <> 'ACTIVE' OR COALESCE(
        length(trim("cardFirstName")) > 0 AND length(trim("cardLastName")) > 0 AND length(trim("cardPhoto")) > 0, false))`);
    await runner.query(`CREATE TABLE partner_field_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "memberId" uuid NOT NULL REFERENCES partner_members(id) ON DELETE CASCADE,
      kind varchar(20) NOT NULL CHECK (kind IN ('CARD_CHANGE','REFERRAL_CLAIM')),
      "targetUserId" uuid REFERENCES users(id) ON DELETE RESTRICT,
      message varchar(1500) NOT NULL CHECK (length(trim(message)) BETWEEN 10 AND 1500),
      status varchar(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "reviewedAt" timestamptz, "reviewedBy" uuid REFERENCES users(id) ON DELETE SET NULL,
      "reviewNote" varchar(300),
      CHECK ((kind = 'REFERRAL_CLAIM') = ("targetUserId" IS NOT NULL)),
      CHECK ((status = 'PENDING') = ("reviewedAt" IS NULL))
    )`);
    await runner.query(`CREATE INDEX partner_requests_member_date ON partner_field_requests("memberId", "createdAt" DESC, id DESC);
      CREATE INDEX partner_requests_pending ON partner_field_requests("createdAt", id) WHERE status='PENDING';
      CREATE UNIQUE INDEX partner_request_pending_card ON partner_field_requests("memberId") WHERE kind='CARD_CHANGE' AND status='PENDING';
      CREATE UNIQUE INDEX partner_request_pending_referral ON partner_field_requests("memberId","targetUserId") WHERE kind='REFERRAL_CLAIM' AND status='PENDING'`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE partner_field_requests');
    await runner.query(`ALTER TABLE partner_members DROP COLUMN "cardFirstName", DROP COLUMN "cardLastName", DROP COLUMN "cardPhoto", DROP COLUMN "cardStatus", DROP COLUMN "cardUpdatedAt", DROP COLUMN "cardUpdatedBy"`);
  }
}
