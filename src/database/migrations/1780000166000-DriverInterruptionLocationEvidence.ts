import { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive, no backfill: historical client positions cannot become trusted evidence. */
export class DriverInterruptionLocationEvidence1780000166000 implements MigrationInterface {
  name = 'DriverInterruptionLocationEvidence1780000166000';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!queryRunner.isTransactionActive) throw new Error('Interruption evidence requires a transaction');
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`SET LOCAL statement_timeout = '30s'`);
    await queryRunner.query(`ALTER TABLE driver_trip_interruption_requests
      ADD COLUMN "fareLocationRecordedAt" timestamptz NULL`);
  }

  async down(): Promise<void> {
    throw new Error('Forward-only interruption evidence; preserve financial provenance');
  }
}
