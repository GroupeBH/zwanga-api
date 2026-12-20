import { IsolatedPostgres } from '../../test/isolated-postgres';
import { ScheduledTaskLeases1780000173000 } from '../database/migrations/1780000173000-ScheduledTaskLeases';
import { runScheduledTask } from './scheduled-task';
import type { DataSource } from 'typeorm';
import { eligiblePushUsers } from '../notifications/active-push-users';
import { randomUUID } from 'node:crypto';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('cross-replica schedule leases', () => {
  const pg = new IsolatedPostgres(bin!);
  let db: DataSource;
  beforeAll(async () => {
    db = await pg.start();
    const runner = db.createQueryRunner();
    try { await new ScheduledTaskLeases1780000173000().up(runner); }
    finally { await runner.release(); }
  }, 90000);
  afterAll(async () => pg.stop());

  it('coordinates parallel and delayed replicas, even when work finishes immediately', async () => {
    const work = jest.fn(async () => undefined);
    const tick = () => runScheduledTask(db, 'test', 3600, work);
    await Promise.all([tick(), tick(), tick()]);
    await tick();
    expect(work).toHaveBeenCalledTimes(1);
    await db.query(`UPDATE scheduled_task_leases SET slot = slot - 1, "leaseUntil" = now() + interval '1 minute'`);
    await tick();
    expect(work).toHaveBeenCalledTimes(1);
    await db.query(`UPDATE scheduled_task_leases SET "leaseUntil" = now() - interval '1 second'`);
    await tick();
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('prefilters push recipients in a batch without sending anything', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.query(`CREATE TABLE notifications ("userId" varchar, "createdAt" timestamp, status varchar, "isAutomatic" boolean);
      CREATE TABLE bookings ("passengerId" uuid, status varchar)`);
    await db.query(`INSERT INTO notifications VALUES
      ($1, now(), 'pending', true), ($2, now() - interval '8 days', 'sent', true), ($3, now(), 'pending', false)`, ids.slice(0, 3));
    await db.query(`INSERT INTO bookings VALUES
      ($1, 'completed'), ($2, 'accepted'), ($3, 'completed'), ($4, 'cancelled')`, ids);
    expect(await eligiblePushUsers(db, ids, 'daily')).toEqual(new Set(ids.slice(1)));
    expect(await eligiblePushUsers(db, ids, 'recommendations')).toEqual(new Set(ids.slice(1, 3)));
  });

  it('records a failure and never clears a newer owner', async () => {
    await expect(runScheduledTask(db, 'failed', 60, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    expect(await db.query(`SELECT outcome, owner FROM scheduled_task_leases WHERE name='failed'`))
      .toEqual([{ outcome: 'failed', owner: null }]);
    await runScheduledTask(db, 'newer', 60, async () => {
      await db.query(`UPDATE scheduled_task_leases SET owner = gen_random_uuid() WHERE name='newer'`);
    });
    expect(await db.query(`SELECT outcome FROM scheduled_task_leases WHERE name='newer'`))
      .toEqual([{ outcome: 'running' }]);
  });
});
