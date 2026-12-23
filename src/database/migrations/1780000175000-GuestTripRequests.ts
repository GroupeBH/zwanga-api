import type { MigrationInterface, QueryRunner } from 'typeorm';
import { limitRideMigration } from './ride-migration-limits';

export class GuestTripRequests1780000175000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query(`ALTER TABLE trip_requests
      ADD COLUMN IF NOT EXISTS "isGuestRide" boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "guestPassenger" jsonb`);
  }

  async down(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query('DROP INDEX IF EXISTS "IDX_guest_request_trip"');
    await runner.query('ALTER TABLE trip_requests DROP COLUMN "guestPassenger", DROP COLUMN "isGuestRide"');
  }
}
