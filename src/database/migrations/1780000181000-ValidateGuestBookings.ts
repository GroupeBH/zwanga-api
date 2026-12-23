import type { MigrationInterface, QueryRunner } from 'typeorm';
import { limitRideMigration } from './ride-migration-limits';

/** Run after the exclusive lock for adding the columns has been released. */
export class ValidateGuestBookings1780000181000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query(`UPDATE bookings b SET "isGuestRide" = true FROM trip_requests r
      WHERE NOT b."isGuestRide" AND r."isGuestRide" AND r."deletedAt" IS NULL
        AND r.status='driver_selected' AND r."tripId"=b."tripId"::text
        AND b."passengerId"=r."passengerId"`);
    await runner.query('ALTER TABLE bookings VALIDATE CONSTRAINT "CHK_guest_booking_contact"');
  }

  async down() {
    // Keep real guest associations. The owning migration removes the constraint.
  }
}
