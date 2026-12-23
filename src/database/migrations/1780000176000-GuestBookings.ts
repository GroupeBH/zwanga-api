import type { MigrationInterface, QueryRunner } from 'typeorm';
import { limitRideMigration } from './ride-migration-limits';

export class GuestBookings1780000176000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await limitRideMigration(runner);
    await runner.query(`ALTER TABLE bookings
      ADD COLUMN "isGuestRide" boolean NOT NULL DEFAULT false,
      ADD COLUMN "guestPassenger" jsonb,
      ADD CONSTRAINT "CHK_guest_booking_contact" CHECK ("isGuestRide" OR "guestPassenger" IS NULL) NOT VALID`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await limitRideMigration(runner);
    await runner.query('ALTER TABLE bookings DROP COLUMN "guestPassenger", DROP COLUMN "isGuestRide"');
  }
}
