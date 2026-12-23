import { MigrationInterface, QueryRunner } from 'typeorm';

// createdAt on trips, bookings and trip_requests already leads the 114000 indexes.
const dates = [
  ['users', 'createdAt'],
  ['trips', 'startedAt'],
  ['trips', 'completedAt'],
] as const;

export class MarketingDateIndexes1780000174000 implements MigrationInterface {
  name = 'MarketingDateIndexes1780000174000';
  transaction = false;

  up(runner: QueryRunner) {
    return this.change(runner, true);
  }

  down(runner: QueryRunner) {
    return this.change(runner, false);
  }

  private async change(runner: QueryRunner, create: boolean) {
    if (runner.isTransactionActive) throw new Error('MarketingDateIndexes requires transaction mode each');
    const [prior] = await runner.query(
      "SELECT current_setting('lock_timeout') AS locks, current_setting('statement_timeout') AS statements",
    );
    try {
      await runner.query("SELECT set_config('lock_timeout','3s',false), set_config('statement_timeout','5min',false)");
      for (const [table, column] of dates) {
        const index = `"IDX_marketing_${table}_${column}"`;
        const [existing] = await runner.query(
          'SELECT indisvalid FROM pg_index WHERE indexrelid=to_regclass($1)', [index],
        );
        // A cancelled concurrent build may leave an invalid index.
        if (existing && (!create || !existing.indisvalid))
          await runner.query(`DROP INDEX CONCURRENTLY IF EXISTS ${index}`);
        if (create && !existing?.indisvalid)
          await runner.query(`CREATE INDEX CONCURRENTLY ${index} ON "${table}" ("${column}")`);
      }
    } finally {
      await runner.query("SELECT set_config('lock_timeout',$1,false), set_config('statement_timeout',$2,false)",
        [prior.locks, prior.statements]);
    }
  }
}
