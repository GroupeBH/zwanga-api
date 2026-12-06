import type { MigrationInterface, QueryRunner } from 'typeorm';

export class BookingDestinationChanges1780000152000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE booking_destination_changes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "bookingId" uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      "tripId" uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      "passengerId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "driverId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status varchar(24) NOT NULL DEFAULT 'pending_driver'
        CHECK(status IN ('pending_driver','accepted','rejected','cancelled','expired')),
      "previousDestination" text,
      "previousDestinationReference" text,
      "previousDestinationPoint" geography(Point,4326) NOT NULL,
      "proposedDestination" text NOT NULL,
      "proposedDestinationReference" text,
      "proposedDestinationPoint" geography(Point,4326) NOT NULL,
      "quoteLocation" geography(Point,4326) NOT NULL,
      "quoteLocationUpdatedAt" timestamptz NOT NULL,
      "previousGrossAmount" numeric(12,2) NOT NULL CHECK("previousGrossAmount" >= 0),
      "previousPassengerAmount" numeric(12,2) NOT NULL CHECK("previousPassengerAmount" >= 0),
      "proposedGrossAmount" numeric(12,2) NOT NULL CHECK("proposedGrossAmount" BETWEEN 0 AND 99999999),
      "proposedPassengerAmount" numeric(12,2) NOT NULL CHECK("proposedPassengerAmount" BETWEEN 0 AND 99999999),
      "proposedSubsidyAmount" numeric(12,2) NOT NULL CHECK("proposedSubsidyAmount" >= 0),
      "pricePerKilometer" numeric(12,2) NOT NULL CHECK("pricePerKilometer" >= 0),
      "originalRouteMeters" integer NOT NULL CHECK("originalRouteMeters" > 0),
      "travelledRouteMeters" integer NOT NULL CHECK("travelledRouteMeters" >= 0),
      "oldRemainingRouteMeters" integer NOT NULL CHECK("oldRemainingRouteMeters" >= 0),
      "newRemainingRouteMeters" integer NOT NULL CHECK("newRemainingRouteMeters" >= 0),
      "proposedRouteMeters" integer NOT NULL CHECK("proposedRouteMeters" >= 0),
      currency varchar(8) NOT NULL DEFAULT 'CDF' CHECK(currency = 'CDF'),
      "expiresAt" timestamptz NOT NULL,
      "respondedAt" timestamptz,
      "respondedByDriverId" uuid REFERENCES users(id) ON DELETE SET NULL,
      "rejectionReason" text,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      CHECK("previousPassengerAmount" <= "previousGrossAmount"),
      CHECK("proposedPassengerAmount" + "proposedSubsidyAmount" = "proposedGrossAmount")
    )`);
    await queryRunner.query(`CREATE INDEX "IDX_booking_destination_changes_booking_created"
      ON booking_destination_changes ("bookingId", "createdAt" DESC, id DESC);
      CREATE INDEX "IDX_booking_destination_changes_trip" ON booking_destination_changes ("tripId");
      CREATE INDEX "IDX_booking_destination_changes_passenger" ON booking_destination_changes ("passengerId");
      CREATE INDEX "IDX_booking_destination_changes_driver" ON booking_destination_changes ("driverId");
      CREATE UNIQUE INDEX "IDX_booking_destination_changes_one_pending"
        ON booking_destination_changes ("bookingId") WHERE status='pending_driver'`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE booking_destination_changes');
  }
}
