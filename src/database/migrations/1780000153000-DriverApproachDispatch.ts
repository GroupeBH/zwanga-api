import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DriverApproachDispatch1780000153000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    const own = !runner.isTransactionActive;
    if (own) await runner.startTransaction();
    try {
      const [settings] = await runner.query(`SELECT current_setting('lock_timeout') AS lock_timeout`);
      await runner.query("SELECT set_config('lock_timeout','3s',true)");
      // Nullable, no default, no backfill: a metadata-only change. NULL means the
      // driver has not yet been matched from a position; the first GPS update
      // after deployment only records the anchor and triggers nothing.
      await runner.query(`ALTER TABLE driver_dispatch_presence
        ADD COLUMN IF NOT EXISTS "approachCheckedPosition" geography(Point,4326),
        ADD COLUMN IF NOT EXISTS "approachCheckedAt" timestamptz`);
      await runner.query("SELECT set_config('lock_timeout',$1,true)", [settings.lock_timeout]);
      if (own) await runner.commitTransaction();
    } catch (error) {
      if (own && runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    }
  }

  async down(runner: QueryRunner): Promise<void> {
    // Positions and leases are untouched; older code never reads these columns.
    await runner.query(`ALTER TABLE driver_dispatch_presence
      DROP COLUMN IF EXISTS "approachCheckedPosition", DROP COLUMN IF EXISTS "approachCheckedAt"`);
  }
}
