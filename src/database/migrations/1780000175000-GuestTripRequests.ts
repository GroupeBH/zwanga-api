import type { MigrationInterface, QueryRunner } from 'typeorm';

export class GuestTripRequests1780000175000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE trip_requests
      ADD COLUMN IF NOT EXISTS "isGuestRide" boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "guestPassenger" jsonb`);
    await runner.query(`CREATE INDEX IF NOT EXISTS "IDX_guest_request_trip" ON trip_requests ("tripId", "passengerId")
      WHERE "isGuestRide" AND "deletedAt" IS NULL`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP INDEX IF EXISTS "IDX_guest_request_trip"');
    await runner.query('ALTER TABLE trip_requests DROP COLUMN "guestPassenger", DROP COLUMN "isGuestRide"');
  }
}
