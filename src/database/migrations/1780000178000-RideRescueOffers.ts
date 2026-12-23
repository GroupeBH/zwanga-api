import type { MigrationInterface, QueryRunner } from 'typeorm';
import { limitRideMigration } from './ride-migration-limits';

export class RideRescueOffers1780000178000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query(`
      CREATE TABLE ride_rescue_offers (
        "bookingId" uuid PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
        "quoteId" uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
        price numeric(14,2) NOT NULL CHECK (price>0),
        "expiresAt" timestamptz NOT NULL,
        replacement uuid UNIQUE
      );
    `);
  }
  async down(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query('DROP INDEX IF EXISTS rescue_recent_stops; DROP TABLE ride_rescue_offers');
  }
}
