import type { MigrationInterface, QueryRunner } from 'typeorm';

export class GuestBookings1780000176000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE bookings
      ADD COLUMN "isGuestRide" boolean NOT NULL DEFAULT false,
      ADD COLUMN "guestPassenger" jsonb,
      ADD CONSTRAINT "CHK_guest_booking_contact" CHECK ("isGuestRide" OR "guestPassenger" IS NULL)`);
    // Linked requests retain the contact in trip_requests. Only the role is copied.
    await runner.query(`UPDATE bookings b SET "isGuestRide" = true FROM trip_requests r
      WHERE r."isGuestRide" AND r."deletedAt" IS NULL AND r.status='driver_selected'
        AND r."tripId"=b."tripId"::text AND b."passengerId"=r."passengerId"`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE bookings DROP COLUMN "guestPassenger", DROP COLUMN "isGuestRide"');
  }
}
