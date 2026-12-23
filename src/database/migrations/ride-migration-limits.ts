import type { QueryRunner } from 'typeorm';

/** Transaction-local so the next migration never inherits the timeouts. */
export async function limitRideMigration(runner: QueryRunner) {
  if (!runner.isTransactionActive) throw new Error('Ride schema changes require a transaction');
  await runner.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
}
