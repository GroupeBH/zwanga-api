import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { jobsSettings, JobsSettings } from './jobs.config';
import { JOBS, JobEvent, JobsRuntime } from './jobs.runtime';

const url = process.env.JOBS_TEST_REDIS_URL;
const integration = url ? describe : describe.skip;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(condition: () => Promise<boolean> | boolean) {
  const end = Date.now() + 15000;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error('Redis integration timed out');
    await sleep(30);
  }
}
integration('BullMQ with disposable Redis only (no SQL/providers/.env)', () => {
  let settings: JobsSettings, client: Redis, queue: Queue;
  let runtimes: JobsRuntime[],
    events: JobEvent[],
    calls: number,
    running: number,
    maximum: number;
  let release: (() => void) | undefined;
  let gate: Promise<void> | undefined;
  const makeRuntime = () =>
    new JobsRuntime(
      settings,
      {
        'sms-marketing-v1': async () => {
          calls++;
          running++;
          maximum = Math.max(maximum, running);
          try {
            await (gate ?? sleep(30));
          } finally {
            running--;
          }
        },
        'kyc-evidence-v1': async () => {},
        'profile-name-review-v1': async () => {},
        'app-updates-v1': async () => {},
        'ongoing-trip-expiry-v1': async () => {},
        'kyc-review-sync-v1': async () => {},
        'store-imports-v1': async () => {},
        'safety-admin-sms-v1': async () => {},
      },
      (event) => events.push(event),
    );
  beforeEach(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== '127.0.0.1' || !parsed.password)
      throw new Error('Disposable loopback Redis required');
    settings = jobsSettings(
      new ConfigService<Record<string | symbol, unknown>>({
        NODE_ENV: 'test',
        BULLMQ_REDIS_URL: url,
        BULLMQ_PREFIX: `jobs-test-${randomUUID()}`,
        REDIS_URL: 'redis://127.0.0.1:1/0',
      }),
    );
    calls = 0;
    running = 0;
    maximum = 0;
    gate = undefined;
    release = undefined;
    events = [];
    runtimes = [];
    client = new Redis({ ...settings.connection, maxRetriesPerRequest: 1 });
    queue = new Queue(JOBS[0].name, {
      connection: client,
      prefix: settings.prefix,
    });
  });
  afterEach(async () => {
    release?.();
    await Promise.all(runtimes.map((runtime) => runtime.stop()));
    await queue.close();
    client.disconnect();
    // The harness shuts down only its own disposable server; no FLUSH/SCAN/DEL.
  });
  it('keeps one scheduler and one concurrent handler across two worker replicas', async () => {
    const a = makeRuntime(),
      b = makeRuntime();
    runtimes.push(a, b);
    await a.start();
    await b.start();
    await a.maintain();
    await b.maintain();
    expect(await queue.getJobSchedulersCount()).toBe(1);
    for (let i = 0; i < 8; i++) await queue.add(JOBS[0].name, { version: 1 });
    await until(() => calls >= 8 && running === 0);
    expect(maximum).toBe(1);
    expect(a.healthy()).toBe(true);
    expect(b.healthy()).toBe(true);
    expect(await queue.getGlobalConcurrency()).toBe(1);
  }, 25000);
  it('recovers a removed scheduler and resumes queued work after worker replacement', async () => {
    const a = makeRuntime();
    runtimes.push(a);
    await a.start();
    await a.stop();
    await queue.removeJobScheduler(`poll-${JOBS[0].name}`);
    expect(await queue.getJobSchedulersCount()).toBe(0);
    const before = calls;
    await queue.add(JOBS[0].name, { version: 1 });
    const b = makeRuntime();
    runtimes.push(b);
    await b.start();
    await until(() => calls > before && running === 0);
    expect(await queue.getJobSchedulersCount()).toBe(1);
    const jobs = await queue.getJobs(['completed', 'delayed', 'wait']);
    expect(
      jobs.every((job) => JSON.stringify(job.data) === '{"version":1}'),
    ).toBe(true);
  }, 25000);
  it('schedules every catalog entry once across replicas, including app updates', async () => {
    const a = makeRuntime(), b = makeRuntime();
    runtimes.push(a, b);
    await a.start();
    await b.start();
    for (const task of JOBS) {
      const current = new Queue(task.name, { connection: client, prefix: settings.prefix });
      try {
        expect(await current.getJobSchedulersCount()).toBe(1);
        expect(await current.getGlobalConcurrency()).toBe(1);
        const job = await current.add(task.name, { version: 1 });
        await until(async () => (await job.getState()) === 'completed');
        expect(job.data).toEqual({ version: 1 });
        expect(events.some(event => event.event === 'queue-metrics' && event.queue === task.name)).toBe(true);
      } finally { await current.close(); }
    }
  }, 25000);
  it('fails an unexpected payload without invoking business processing', async () => {
    const runtime = makeRuntime();
    runtimes.push(runtime);
    await runtime.start();
    const job = await queue.add('unexpected', {
      version: 1,
      unexpected: 'synthetic',
    });
    await until(async () => (await job.getState()) === 'failed');
    const failed = await queue.getJob(job.id!);
    expect(failed?.failedReason).toBe('JOB_CONTRACT_INVALID');
    expect(events.some((event) => event.event === 'job-failed')).toBe(true);
    expect(JSON.stringify(events)).not.toContain('synthetic');
  }, 25000);
  it('drains the in-flight handler on graceful shutdown', async () => {
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = makeRuntime();
    runtimes.push(runtime);
    await runtime.start();
    await until(() => running > 0);
    let closed = false;
    const close = runtime.stop().then(() => {
      closed = true;
    });
    await sleep(60);
    expect(runtime.healthy()).toBe(false);
    expect(closed).toBe(false);
    release!();
    await close;
    expect(running).toBe(0);
    expect(closed).toBe(true);
  }, 25000);
  it('never persists a handler exception containing sensitive details', async () => {
    const runtime = new JobsRuntime(
      settings,
      {
        'sms-marketing-v1': async () => {
          throw new Error('synthetic-provider-secret');
        },
        'kyc-evidence-v1': async () => {},
        'profile-name-review-v1': async () => {},
        'app-updates-v1': async () => {},
        'ongoing-trip-expiry-v1': async () => {},
        'kyc-review-sync-v1': async () => {},
        'store-imports-v1': async () => {},
        'safety-admin-sms-v1': async () => {},
      },
      (event) => events.push(event),
    );
    runtimes.push(runtime);
    await runtime.start();
    await until(async () => (await queue.getFailedCount()) > 0);
    const [failed] = await queue.getFailed();
    expect(failed.failedReason).toBe('BACKGROUND_JOB_FAILED');
    expect(JSON.stringify(failed.stacktrace)).not.toContain(
      'synthetic-provider-secret',
    );
    expect(JSON.stringify(events)).not.toContain('synthetic-provider-secret');
  }, 25000);
  it('reconnects after the disposable Redis closes worker connections', async () => {
    const runtime = makeRuntime();
    runtimes.push(runtime);
    await runtime.start();
    await until(() => calls > 0 && running === 0);
    const before = calls;
    // Own authenticated ephemeral server only. The control/test connection survives.
    await client.call('CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes');
    await queue.add(JOBS[0].name, { version: 1 });
    await until(() => calls > before && running === 0 && runtime.healthy());
    await runtime.maintain();
    expect(await queue.getJobSchedulersCount()).toBe(1);
    expect(await queue.getFailedCount()).toBe(0);
    expect(maximum).toBe(1);
  }, 25000);
  it('refuses an actual eviction-capable Redis before consuming anything', async () => {
    await client.config('SET', 'maxmemory-policy', 'allkeys-lru');
    const runtime = makeRuntime();
    runtimes.push(runtime);
    try {
      await expect(runtime.start()).rejects.toThrow('BULLMQ_STARTUP_FAILED');
      expect(calls).toBe(0);
      expect(runtime.healthy()).toBe(false);
    } finally {
      await client.config('SET', 'maxmemory-policy', 'noeviction');
    }
  }, 25000);
});
