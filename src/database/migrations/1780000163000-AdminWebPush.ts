import { MigrationInterface, QueryRunner } from 'typeorm';
import { assertAdminWebPushSchema } from './helpers/admin-web-push-schema';

export class AdminWebPush1780000163000 implements MigrationInterface {
  name = 'AdminWebPush1780000163000';

  async up(q: QueryRunner): Promise<void> {
    // Some local databases already have this DDL without its migration receipt.
    // Adopt only the exact compatible schema; never fake history or erase rows.
    const ownTransaction = !q.isTransactionActive;
    if (ownTransaction) await q.startTransaction();
    try {
      await q.query("SET LOCAL lock_timeout = '5s'");
      await q.query("SET LOCAL statement_timeout = '30s'");
      await q.query(
        "SELECT pg_advisory_xact_lock(hashtext('zwanga-admin-web-push-migration'))",
      );
      await assertAdminWebPushSchema(q, true);
      await q.query(`CREATE TABLE IF NOT EXISTS admin_web_push_subscriptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "userId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint text NOT NULL UNIQUE, p256dh text NOT NULL, auth text NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS "IDX_admin_web_push_user" ON admin_web_push_subscriptions("userId");
      CREATE TABLE IF NOT EXISTS admin_web_push_deliveries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "notificationId" uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
        "subscriptionId" uuid NOT NULL REFERENCES admin_web_push_subscriptions(id) ON DELETE CASCADE,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','suppressed')),
        attempts integer NOT NULL DEFAULT 0, "retryAt" timestamptz NOT NULL DEFAULT now(),
        "leaseToken" uuid, "createdAt" timestamptz NOT NULL DEFAULT now(), "sentAt" timestamptz,
        UNIQUE("notificationId","subscriptionId"));
      CREATE INDEX IF NOT EXISTS "IDX_admin_web_push_due" ON admin_web_push_deliveries("retryAt",id) WHERE status='pending';
      CREATE INDEX IF NOT EXISTS "IDX_notifications_field_requests" ON notifications("createdAt","userId") WHERE data->>'type'='field_request_created';`);
      await assertAdminWebPushSchema(q, false);
      if (ownTransaction) await q.commitTransaction();
    } catch (error) {
      if (ownTransaction && q.isTransactionActive)
        await q.rollbackTransaction();
      throw error;
    }
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX "IDX_notifications_field_requests"; DROP TABLE admin_web_push_deliveries; DROP TABLE admin_web_push_subscriptions;`,
    );
  }
}
