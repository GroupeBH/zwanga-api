import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DestinationRecovery1780000164000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE booking_destination_recoveries (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      "changeId" uuid NOT NULL REFERENCES booking_destination_changes(id) ON DELETE CASCADE,
      "bookingId" uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      "passengerId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mode varchar(24) NOT NULL CHECK (mode IN ('driver_stop', 'passenger_exit')),
      "interruptionId" uuid REFERENCES passenger_trip_interruption_requests(id),
      "exitedAt" timestamptz,
      "replacementRequestId" uuid REFERENCES trip_requests(id),
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "UQ_destination_recovery_change" UNIQUE ("changeId"),
      CONSTRAINT "UQ_destination_recovery_request" UNIQUE ("replacementRequestId"),
      CONSTRAINT "CHK_destination_recovery_exit" CHECK ("exitedAt" IS NULL OR mode = 'passenger_exit')
    )`);
    await runner.query('CREATE INDEX "IDX_destination_recovery_booking" ON booking_destination_recoveries ("bookingId")');
    await runner.query('CREATE INDEX "IDX_destination_recovery_passenger" ON booking_destination_recoveries ("passengerId")');
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE booking_destination_recoveries');
  }
}
