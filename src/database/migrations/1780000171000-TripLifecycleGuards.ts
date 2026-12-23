import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TripLifecycleGuards1780000171000 implements MigrationInterface {
  private async bound(runner: QueryRunner) {
    if (!runner.isTransactionActive)
      throw new Error('Trip lifecycle guards require a transaction');
    await runner.query("SET LOCAL lock_timeout = '3s'");
    await runner.query("SET LOCAL statement_timeout = '10s'");
  }

  async up(runner: QueryRunner): Promise<void> {
    await this.bound(runner);
    await runner.query(
      'ALTER TABLE trip_requests ADD COLUMN "deletedAt" timestamptz',
    );
    await runner.query(
      'ALTER TABLE trips ADD COLUMN "ongoingExpiryAnchorAt" timestamp',
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    await this.bound(runner);
    await runner.query(
      'LOCK TABLE trip_requests, trips IN ACCESS EXCLUSIVE MODE',
    );
    const [row] = await runner.query(`SELECT
      EXISTS (SELECT 1 FROM trip_requests WHERE "deletedAt" IS NOT NULL) OR
      EXISTS (SELECT 1 FROM trips WHERE "ongoingExpiryAnchorAt" IS NOT NULL) AS used`);
    if (row.used)
      throw new Error(
        'Trip lifecycle data in use. Keep the additive migration.',
      );
    await runner.query('ALTER TABLE trips DROP COLUMN "ongoingExpiryAnchorAt"');
    await runner.query('ALTER TABLE trip_requests DROP COLUMN "deletedAt"');
  }
}
