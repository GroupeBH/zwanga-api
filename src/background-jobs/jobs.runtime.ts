import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { JobsSettings } from './jobs.config';
import { JobFailure, type FailureCategory } from './job-failure';

import { JOBS, type JobName, type JobHandlers } from './jobs.catalog';
export { JOBS, type JobName, type JobHandlers } from './jobs.catalog';
export type JobEvent = {
  event: string;
  category?: FailureCategory;
  queue?: JobName;
  waiting?: number;
  failed?: number;
  oldestWaitingSeconds?: number;
};

export function assertNoEviction(info: string) {
  if (!/^maxmemory_policy:noeviction\r?$/m.test(info))
    throw new Error('BULLMQ_REQUIRES_NOEVICTION');
}

export async function deadline<T>(
  promise: Promise<T>,
  milliseconds: number,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('BULLMQ_DEADLINE')),
          milliseconds,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** BullMQ is a wake-up mechanism. SQL remains the durable business outbox.
 * No phone, SMS text, provider payload, token or KYC document enters Redis.
 */
export class JobsRuntime {
  private control?: Redis;
  private queues = new Map<JobName, Queue>();
  private workers: Worker[] = [];
  private workerConnections: Redis[] = [];
  private timer?: NodeJS.Timeout;
  private maintenance?: Promise<void>;
  private lastMaintenance = 0;
  private stopping = false;

  constructor(
    private readonly settings: JobsSettings,
    private readonly handlers: JobHandlers,
    private readonly report: (event: JobEvent) => void,
  ) {}

  async start() {
    if (this.control) throw new Error('BULLMQ_ALREADY_STARTED');
    this.control = new Redis({
      ...this.settings.connection,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      commandTimeout: 5000,
      enableOfflineQueue: false,
    });
    this.control.on('error', () => this.report({ event: 'redis-unavailable' }));
    try {
      await deadline(this.control.connect(), 10_000);
      assertNoEviction(await this.control.info('memory'));
      for (const task of JOBS) {
        const queue = new Queue(task.name, {
          connection: this.control,
          prefix: this.settings.prefix,
          defaultJobOptions: {
            attempts: 1,
            removeOnComplete: { age: 3600, count: 100 },
            removeOnFail: { age: 7 * 86400, count: 500 },
          },
          streams: { events: { maxLen: 1000 } },
        });
        queue.on('error', () =>
          this.report({ event: 'queue-error', queue: task.name }),
        );
        this.queues.set(task.name, queue);
        const connection = new Redis({
          ...this.settings.connection,
          maxRetriesPerRequest: null,
        });
        connection.on('error', () =>
          this.report({ event: 'worker-redis-unavailable', queue: task.name }),
        );
        this.workerConnections.push(connection);
        const worker = new Worker(
          task.name,
          async (job) => {
            // Only the versioned scheduler can invoke these handlers; reject arbitrary jobs.
            if (
              job.name !== task.name ||
              job.data?.version !== 1 ||
              Object.keys(job.data).length !== 1
            )
              throw new Error('JOB_CONTRACT_INVALID');
            if (this.stopping) return;
            try {
              await this.handlers[task.name]();
            } catch (error) {
              throw new JobFailure(error);
            }
          },
          {
            connection,
            prefix: this.settings.prefix,
            autorun: false,
            concurrency: 1,
            lockDuration: 60_000,
            stalledInterval: 30_000,
            maxStalledCount: 1,
          },
        );
        worker.on('error', () =>
          this.report({ event: 'worker-error', queue: task.name }),
        );
        worker.on('failed', (_job, error) =>
          this.report({
            event: 'job-failed', queue: task.name,
            category: error instanceof JobFailure ? error.category : 'unknown',
          }),
        );
        worker.on('stalled', () =>
          this.report({ event: 'job-stalled', queue: task.name }),
        );
        this.workers.push(worker);
        await deadline(worker.waitUntilReady(), 10_000);
      }
      await this.maintain();
      for (const worker of this.workers)
        void worker.run().catch(() => this.report({ event: 'worker-stopped' }));
      this.timer = setInterval(() => {
        void this.maintain().catch(() =>
          this.report({ event: 'maintenance-failed' }),
        );
      }, 60_000);
      this.timer.unref();
    } catch {
      await this.stop(true);
      throw new Error('BULLMQ_STARTUP_FAILED');
    }
  }

  healthy() {
    return (
      !this.stopping &&
      this.control?.status === 'ready' &&
      this.workers.length === JOBS.length &&
      this.workers.every((worker) => worker.isRunning()) &&
      Date.now() - this.lastMaintenance < 180_000
    );
  }

  /** Recreate schedulers after Redis recovery. Never recreate business records. */
  maintain(): Promise<void> {
    if (this.maintenance) return this.maintenance;
    if (this.stopping) return Promise.resolve();
    this.maintenance = this.reconcile().finally(() => {
      this.maintenance = undefined;
    });
    return this.maintenance;
  }
  private async reconcile() {
    assertNoEviction(await this.control!.info('memory'));
    for (const task of JOBS) {
      const queue = this.queues.get(task.name)!;
      await queue.setGlobalConcurrency(1);
      await queue.upsertJobScheduler(
        `poll-${task.name}`,
        { every: task.every },
        {
          name: task.name,
          data: { version: 1 },
          opts: {
            attempts: 1,
            removeOnComplete: { age: 3600, count: 100 },
            removeOnFail: { age: 7 * 86400, count: 500 },
          },
        },
      );
      const counts = await queue.getJobCounts('wait', 'failed');
      const [oldest] = await queue.getJobs(['wait'], 0, 0, true);
      this.report({
        event: 'queue-metrics',
        queue: task.name,
        waiting: counts.wait ?? 0,
        failed: counts.failed ?? 0,
        oldestWaitingSeconds: oldest
          ? Math.max(0, (Date.now() - oldest.timestamp) / 1000)
          : 0,
      });
    }
    this.lastMaintenance = Date.now();
    this.report({ event: 'heartbeat' });
  }

  async stop(force = false) {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await Promise.allSettled(this.workers.map((worker) => worker.close(force)));
    await this.maintenance?.catch(() => undefined);
    await Promise.allSettled(
      [...this.queues.values()].map((queue) => queue.close()),
    );
    for (const connection of this.workerConnections) connection.disconnect();
    this.control?.disconnect();
  }
}
