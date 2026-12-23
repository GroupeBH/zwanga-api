import type { MigrationInterface, QueryRunner } from 'typeorm';
import { limitRideMigration } from './ride-migration-limits';

export class RescueSupport1780000179000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query(`
      ALTER TABLE ride_rescue_offers
        ADD COLUMN "supportDueAt" timestamptz,
        ADD COLUMN "supportTicketId" uuid REFERENCES support_tickets(id) ON DELETE SET NULL;
      CREATE INDEX rescue_support_due ON ride_rescue_offers ("supportDueAt") WHERE "supportDueAt" IS NOT NULL;
      UPDATE ride_rescue_offers o SET "supportDueAt" = r."createdAt" + interval '3 minutes'
        FROM trip_requests r WHERE o.replacement=r.id AND r."deletedAt" IS NULL
          AND r.status IN ('pending','offers_received') AND r."selectedDriverId" IS NULL
          AND r."departureDateMax" > LOCALTIMESTAMP AND r."immediateDispatch";
    `);
  }
  async down(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query('DROP INDEX IF EXISTS "IDX_notifications_rescue_support"');
    await runner.query('ALTER TABLE ride_rescue_offers DROP COLUMN "supportDueAt", DROP COLUMN "supportTicketId"');
  }
}
