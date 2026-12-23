import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';

type Database = Pick<DataSource, 'query'>;

// One row per recurring task. Database time keeps replicas in the same slot.
// The lease is only for scheduling. Domain locks and idempotency remain mandatory.
export async function runScheduledTask(
  db: Database, name: string, periodSeconds: number, work: () => Promise<unknown>,
): Promise<void> {
  const owner = randomUUID();
  const acquired = await db.query(
    `INSERT INTO scheduled_task_leases AS current_task(name, slot, owner, "leaseUntil", outcome)
     VALUES ($1, floor(extract(epoch FROM statement_timestamp()) / $2::integer),
       $3, clock_timestamp() + interval '90 seconds', 'running')
     ON CONFLICT(name) DO UPDATE SET slot = excluded.slot, owner = excluded.owner,
       "leaseUntil" = excluded."leaseUntil", "startedAt" = clock_timestamp(),
       "finishedAt" = NULL, outcome = 'running'
     WHERE current_task.slot < excluded.slot AND current_task."leaseUntil" <= clock_timestamp()
     RETURNING name`,
    [name, periodSeconds, owner],
  );
  if (!acquired.length) return;

  // No open transaction or database connection during provider calls.
  const renew = async () => {
    const [, affected] = await db.query(
      `UPDATE scheduled_task_leases SET "leaseUntil" = clock_timestamp() + interval '90 seconds'
       WHERE name = $1 AND owner = $2 AND "leaseUntil" > clock_timestamp()`,
      [name, owner],
    );
    if (!affected) Logger.warn(`SCHEDULED_TASK_LEASE_LOST task=${name}`, 'Scheduler');
  };
  const heartbeat = setInterval(() => {
    void renew().catch(() => Logger.warn(`SCHEDULED_TASK_RENEW_FAILED task=${name}`, 'Scheduler'));
  }, 30_000);
  heartbeat.unref();
  let outcome = 'failed';
  try {
    await work();
    outcome = 'success';
  } finally {
    clearInterval(heartbeat);
    await db.query(
      `UPDATE scheduled_task_leases SET "finishedAt" = clock_timestamp(), outcome = $3,
         "leaseUntil" = clock_timestamp(), owner = NULL WHERE name = $1 AND owner = $2`,
      [name, owner, outcome],
    );
  }
}
