import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Paid waiting (pickup and passenger stops) and the trace of passenger separations.
 * Additive only: new nullable/defaulted booking columns and two new tables.
 */
export class BookingWaitingAndStops1780000154000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    // Constant default: metadata-only on PostgreSQL 11+, no table rewrite.
    await queryRunner.query(`ALTER TABLE bookings
      ADD COLUMN IF NOT EXISTS "waitingFeeAmount" numeric(10,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "pickupWaitSettledAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "pickupWaitNoticeAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "pickupWaitEndedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "activeStopStartedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "passengerSeparatedSince" timestamptz`);
    // Rides already waiting or on board when the rule appears were never told about it: exempt them.
    await queryRunner.query(`UPDATE bookings SET "pickupWaitSettledAt" = now(), "pickupWaitNoticeAt" = now()
      WHERE status = 'accepted' AND "driverPickupArrivedAt" IS NOT NULL AND "pickupWaitSettledAt" IS NULL`);

    await queryRunner.query(`CREATE TABLE IF NOT EXISTS booking_waits (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "bookingId" uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      "tripId" uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      "passengerId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "driverId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind varchar(16) NOT NULL CHECK(kind IN ('pickup','stop')),
      status varchar(16) NOT NULL CHECK(status IN ('requested','active','ended','declined','cancelled','expired')),
      note text,
      "requestedAt" timestamptz NOT NULL DEFAULT now(),
      "expiresAt" timestamptz,
      "respondedAt" timestamptz,
      "declineReason" text,
      "startedAt" timestamptz,
      "endedAt" timestamptz,
      "endReason" varchar(32),
      "endedByUserId" uuid REFERENCES users(id) ON DELETE SET NULL,
      "startLocation" geography(Point,4326),
      "paidNoticeAt" timestamptz,
      "freeMinutes" smallint NOT NULL CHECK("freeMinutes" >= 0),
      "ratePerMinute" numeric(10,2) NOT NULL CHECK("ratePerMinute" >= 0),
      "maxBillableMinutes" smallint NOT NULL CHECK("maxBillableMinutes" >= 0),
      "billableMinutes" integer NOT NULL DEFAULT 0 CHECK("billableMinutes" >= 0),
      "feeAmount" numeric(10,2) NOT NULL DEFAULT 0 CHECK("feeAmount" >= 0),
      "feeStatus" varchar(16) NOT NULL DEFAULT 'none' CHECK("feeStatus" IN ('none','charged','not_charged')),
      "feeNotChargedReason" varchar(40),
      currency varchar(8) NOT NULL DEFAULT 'CDF' CHECK(currency = 'CDF'),
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      CHECK("endedAt" IS NULL OR "startedAt" IS NULL OR "endedAt" >= "startedAt"),
      CHECK(status <> 'active' OR "startedAt" IS NOT NULL),
      CHECK(status <> 'ended' OR ("startedAt" IS NOT NULL AND "endedAt" IS NOT NULL))
    )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_booking_waits_booking_created"
        ON booking_waits ("bookingId", "createdAt" DESC, id DESC);
      CREATE INDEX IF NOT EXISTS "IDX_booking_waits_trip" ON booking_waits ("tripId");
      CREATE INDEX IF NOT EXISTS "IDX_booking_waits_passenger" ON booking_waits ("passengerId");
      CREATE INDEX IF NOT EXISTS "IDX_booking_waits_driver" ON booking_waits ("driverId");
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_booking_waits_one_pickup"
        ON booking_waits ("bookingId") WHERE kind='pickup';
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_booking_waits_one_open_stop"
        ON booking_waits ("bookingId") WHERE kind='stop' AND status IN ('requested','active')`);

    await queryRunner.query(`CREATE TABLE IF NOT EXISTS booking_passenger_separations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "bookingId" uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      "tripId" uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      "passengerId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "waitId" uuid REFERENCES booking_waits(id) ON DELETE SET NULL,
      "startedAt" timestamptz NOT NULL,
      "lastObservedAt" timestamptz NOT NULL,
      "endedAt" timestamptz,
      "endReason" varchar(24),
      "startDistanceMeters" integer NOT NULL CHECK("startDistanceMeters" >= 0),
      "maxDistanceMeters" integer NOT NULL CHECK("maxDistanceMeters" >= 0),
      "vehicleStartLocation" geography(Point,4326) NOT NULL,
      "passengerStartLocation" geography(Point,4326) NOT NULL,
      "passengerFarthestLocation" geography(Point,4326) NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CHECK("endedAt" IS NULL OR "endedAt" >= "startedAt")
    )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_booking_separations_booking_started"
        ON booking_passenger_separations ("bookingId", "startedAt" DESC);
      CREATE INDEX IF NOT EXISTS "IDX_booking_separations_trip" ON booking_passenger_separations ("tripId");
      CREATE INDEX IF NOT EXISTS "IDX_booking_separations_passenger" ON booking_passenger_separations ("passengerId");
      CREATE INDEX IF NOT EXISTS "IDX_booking_separations_wait" ON booking_passenger_separations ("waitId");
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_booking_separations_one_open"
        ON booking_passenger_separations ("bookingId") WHERE "endedAt" IS NULL`);
  }

  /** Fees already added to a booking price stay in that price; only their breakdown is dropped. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS booking_passenger_separations');
    await queryRunner.query('DROP TABLE IF EXISTS booking_waits');
    await queryRunner.query(`ALTER TABLE bookings
      DROP COLUMN IF EXISTS "passengerSeparatedSince",
      DROP COLUMN IF EXISTS "activeStopStartedAt",
      DROP COLUMN IF EXISTS "pickupWaitEndedAt",
      DROP COLUMN IF EXISTS "pickupWaitNoticeAt",
      DROP COLUMN IF EXISTS "pickupWaitSettledAt",
      DROP COLUMN IF EXISTS "waitingFeeAmount"`);
  }
}
