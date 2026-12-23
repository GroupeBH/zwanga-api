import type { MigrationInterface, QueryRunner } from 'typeorm';
import { limitRideMigration } from './ride-migration-limits';

export class GuestRideAccess1780000177000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query(`
      CREATE TABLE guest_ride_access (
        "bookingId" uuid PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
        "guestId" uuid NOT NULL,
        invitation uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
        phone text,
        "issuedAt" timestamptz NOT NULL DEFAULT now(),
        "linkedUserId" uuid REFERENCES users(id) ON DELETE SET NULL,
        "linkedAt" timestamptz,
        "smsSent" boolean NOT NULL DEFAULT false,
        "whatsappSent" boolean NOT NULL DEFAULT false,
        attempts smallint NOT NULL DEFAULT 0,
        "retryAt" timestamptz DEFAULT now(),
        "codeHash" text, "codeSentAt" timestamptz, "codeAttempts" smallint NOT NULL DEFAULT 0,
        "codeCount" smallint NOT NULL DEFAULT 0
      );
      CREATE INDEX guest_ride_match ON guest_ride_access(phone, "issuedAt") WHERE "linkedAt" IS NULL;
      CREATE INDEX guest_ride_account ON guest_ride_access("linkedUserId", "issuedAt" DESC);
      CREATE INDEX guest_ride_dispatch ON guest_ride_access("retryAt") WHERE "retryAt" IS NOT NULL;
      CREATE TABLE guest_ride_sessions (
        digest text PRIMARY KEY, "bookingId" uuid NOT NULL REFERENCES guest_ride_access("bookingId") ON DELETE CASCADE,
        expires timestamptz NOT NULL
      );
      CREATE INDEX guest_ride_expiry ON guest_ride_sessions(expires);
    `);
  }
  async down(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query('DROP TABLE guest_ride_sessions, guest_ride_access; DROP INDEX IF EXISTS guest_ride_pickups');
  }
}
