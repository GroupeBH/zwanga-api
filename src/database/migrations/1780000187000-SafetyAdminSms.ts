import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SafetyAdminSms1780000187000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      CREATE TABLE safety_admin_sms (
        "alertId" uuid NOT NULL REFERENCES safety_alerts(id) ON DELETE CASCADE,
        "adminId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "ticketId" uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
        state text NOT NULL DEFAULT 'pending'
          CHECK (state IN ('pending','sending','accepted','uncertain','skipped')),
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("alertId","adminId")
      );
      CREATE INDEX safety_admin_sms_due ON safety_admin_sms ("createdAt")
        WHERE state IN ('pending','sending');
    `);
  }

  async down(q: QueryRunner) {
    await q.query('DROP TABLE safety_admin_sms');
  }
}
