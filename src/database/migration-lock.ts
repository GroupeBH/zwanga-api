import { DataSource, MigrationExecutor, QueryRunner } from 'typeorm';

// Keep the lock and all transactional / concurrent migrations on the same connection.
// The dedicated migration process destroys its pool after this operation.
export async function runLockedMigrations(db: DataSource) {
  const runner: QueryRunner = db.createQueryRunner();
  await runner.connect();
  let locked = false;
  try {
    const [row] = await runner.query(
      "SELECT pg_try_advisory_lock(hashtext('zwanga:typeorm_migrations')) AS locked",
    );
    if (!row.locked) throw new Error('MIGRATION_ALREADY_RUNNING');
    locked = true;
    await runner.query("SET lock_timeout='5s'; SET statement_timeout='5min'; SET idle_in_transaction_session_timeout='60s'");
    const executor = new MigrationExecutor(db, runner);
    executor.transaction = 'each';
    return await executor.executePendingMigrations();
  } finally {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      if (locked) {
        await runner.query("SELECT pg_advisory_unlock(hashtext('zwanga:typeorm_migrations'))");
        await runner.query('RESET lock_timeout; RESET statement_timeout; RESET idle_in_transaction_session_timeout');
      }
    } finally {
      await runner.release();
    }
  }
}
