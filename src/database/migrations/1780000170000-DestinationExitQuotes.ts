import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DestinationExitQuotes1780000170000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Destination exit quotes require a transaction');
    await runner.query("SET LOCAL lock_timeout = '3s'");
    await runner.query("SET LOCAL statement_timeout = '10s'");
    await runner.query(`CREATE TABLE booking_destination_exit_quotes (
      "changeId" uuid PRIMARY KEY REFERENCES booking_destination_changes(id) ON DELETE CASCADE,
      "bookingId" uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      "passengerId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      fare jsonb NOT NULL,
      evidence jsonb NOT NULL,
      "issuedAt" timestamptz NOT NULL,
      "expiresAt" timestamptz NOT NULL,
      CONSTRAINT "CHK_destination_exit_quote_lifetime" CHECK (
        "expiresAt" > "issuedAt" AND "expiresAt" <= "issuedAt" + interval '60 seconds')
    )`);
    await runner.query('CREATE INDEX "IDX_destination_exit_quote_booking" ON booking_destination_exit_quotes ("bookingId")');
    await runner.query('CREATE INDEX "IDX_destination_exit_quote_passenger" ON booking_destination_exit_quotes ("passengerId")');
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Destination exit quotes require a transaction');
    await runner.query("SET LOCAL lock_timeout = '3s'");
    await runner.query("SET LOCAL statement_timeout = '10s'");
    await runner.query('DROP TABLE booking_destination_exit_quotes');
  }
}
