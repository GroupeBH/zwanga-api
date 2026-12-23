import db from './data-source';
import { runLockedMigrations } from './migration-lock';

async function main() {
  // Keep the CLI safety defaults even when the developer's API enables synchronization.
  db.setOptions({ synchronize: false, migrationsRun: false, dropSchema: false, logging: false });
  await db.initialize();
  try {
    const applied = await runLockedMigrations(db);
    console.log(`Applied ${applied.length} migration(s).`);
  } finally {
    await db.destroy();
  }
}

// The ECS waiter must not leave a migration process running indefinitely.
const deadline = setTimeout(() => {
  console.error('MIGRATION_DEADLINE_EXCEEDED');
  process.exit(1);
}, 8 * 60_000);
main().catch((error: unknown) => {
  const code = (error as { code?: string })?.code;
  const reason = error instanceof Error && error.message === 'MIGRATION_ALREADY_RUNNING'
    ? error.message
    : typeof code === 'string' && /^[A-Z0-9]{5}$/.test(code) ? code : 'UNKNOWN';
  console.error(`Migration failed (${reason}). Inspect migration history before retrying.`);
  process.exitCode = 1;
}).finally(() => clearTimeout(deadline));
