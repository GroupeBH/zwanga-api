'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { Queue } = require('bullmq');
const { Redis } = require('ioredis');
const { minimalEnvironment } = require('../load/isolation.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function workerProcessSmoke(dbOptions, redisUrl, allowHealthPort) {
  // Separate build prevents rebuilding/restarting the developer's live API.
  const entry = path.resolve(
    __dirname,
    '../../tmp/jobs-e2e/backend-dist/background-jobs/main.js',
  );
  if (!fs.existsSync(entry))
    throw new Error('Build the isolated worker before the E2E run');
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'zwanga-jobs-smoke-'),
  );
  let child, client, closed;
  const queues = [];
  const prefix = `jobs-smoke-${randomUUID()}`;
  try {
    if (
      [directory, path.dirname(directory)].some((p) =>
        fs.existsSync(path.join(p, '.env')),
      )
    )
      throw new Error('Unsafe environment directory');
    const output = [];
    child = spawn(
      process.execPath,
      [
        '--max-old-space-size=256',
        '-r',
        path.join(__dirname, 'worker-preload.cjs'),
        entry,
      ],
      {
        cwd: directory,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: minimalEnvironment({
          NODE_ENV: 'test',
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_REGION: 'eu-central-1',
          DATABASE_HOST: '127.0.0.1',
          DATABASE_PORT: String(dbOptions.port),
          DATABASE_USER: 'audit_test',
          DATABASE_NAME: 'postgres',
          TYPEORM_SYNCHRONIZE: 'false',
          BULLMQ_ENABLED: 'true',
          BULLMQ_REDIS_URL: redisUrl,
          BULLMQ_PREFIX: prefix,
          BULLMQ_METRICS_ENVIRONMENT: 'e2e',
          SMS_MARKETING_ENABLED: 'false',
          DIDIT_KYC_ARCHIVE_ENABLED: 'false',
        }),
      },
    );
    child.stdout.on('data', (b) => output.push(b.toString()));
    child.stderr.on('data', (b) => output.push(b.toString()));
    let launchError;
    child.once('error', (error) => {
      launchError = error;
    });
    // Windows can still hold the child's cwd after `exit`, until stdio closes.
    // Wait for `close` before removing that directory, including failure paths.
    closed = new Promise((resolve) =>
      child.once('close', (code) => resolve(code)),
    );
    let healthPort;
    child.on('message', (message) => {
      if (
        message?.type !== 'isolated-health-ready' ||
        !Number.isInteger(message.port) ||
        message.port < 1 ||
        message.port > 65535
      )
        return;
      healthPort = message.port;
      allowHealthPort(healthPort);
    });
    // ECS gives the worker a 60 s startPeriod (infra-aws/background-jobs.tf).
    // Include probe latency in the startup deadline.
    const started = performance.now();
    const readyBy = started + 60_000;
    let healthy = false;
    while (performance.now() < readyBy) {
      if (launchError || child.exitCode !== null)
        throw new Error(
          'Worker process failed: ' + output.join('').slice(-2200),
        );
      if (!healthPort) {
        await sleep(150);
        continue;
      }
      try {
        const remainingMs = Math.max(1, Math.ceil(readyBy - performance.now()));
        const res = await fetch(`http://127.0.0.1:${healthPort}/health/live`, {
          signal: AbortSignal.timeout(Math.min(5000, remainingMs)),
        });
        healthy = res.status === 200 && (await res.text()) === 'ok';
      } catch {
        /* bounded boot wait */
      }
      if (healthy) break;
      await sleep(150);
    }
    if (!healthy) {
      throw new Error(
        healthPort
          ? 'Worker did not pass /health/live within 60 s'
          : 'Worker did not open its health listener within 60 s',
      );
    }
    const startupMs = Math.round(performance.now() - started);
    if (
      (await fetch(`http://127.0.0.1:${healthPort}/admin/sms-marketing/status`))
        .status !== 404
    )
      throw new Error('Unexpected business route on worker');
    client = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
    const completedQueues = [];
    for (const name of [
      'sms-marketing-v1',
      'kyc-evidence-v1',
      'profile-name-review-v1',
      'app-updates-v1',
      'ongoing-trip-expiry-v1',
      'kyc-review-sync-v1',
      'store-imports-v1',
      'safety-admin-sms-v1',
    ]) {
      const queue = new Queue(name, { connection: client, prefix });
      queues.push(queue);
      const job = await queue.add(name, { version: 1 });
      const end = Date.now() + 10000;
      while ((await job.getState()) !== 'completed') {
        if ((await job.getState()) === 'failed' || Date.now() > end)
          throw new Error('Standalone worker did not complete queue: ' + name);
        await sleep(80);
      }
      if (await queue.getFailedCount())
        throw new Error('Failed standalone worker jobs: ' + name);
      completedQueues.push(name);
    }
    const metrics = output
      .join('')
      .split(/\r?\n/)
      .flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
    if (!metrics.some((m) => m.Heartbeat === 1 && m.Environment === 'e2e'))
      throw new Error('Missing EMF heartbeat');
    if (metrics.some((m) => m.Errors))
      throw new Error('Worker emitted error metrics');
    child.send('test-sigterm');
    let deadline;
    const code = await Promise.race([
      closed,
      new Promise((resolve) => {
        deadline = setTimeout(() => resolve('timeout'), 15000);
      }),
    ]).finally(() => clearTimeout(deadline));
    if (code !== 0)
      throw new Error('Worker did not drain and exit cleanly: ' + code);
    return {
      startupMs,
      health: 200,
      businessRoute: 404,
      exitCode: code,
      emfEvents: metrics.length,
      completedQueues,
    };
  } finally {
    for (const queue of queues) await queue.close();
    client?.disconnect();
    if (child && child.exitCode === null) child.kill();
    if (closed) {
      let cleanupDeadline;
      try {
        await Promise.race([
          closed,
          new Promise((_, reject) => {
            cleanupDeadline = setTimeout(
              () =>
                reject(
                  new Error(
                    'Isolated worker did not close; temporary directory retained',
                  ),
                ),
              5000,
            );
          }),
        ]);
      } finally {
        clearTimeout(cleanupDeadline);
      }
    }
    if (
      path
        .resolve(directory)
        .startsWith(path.resolve(os.tmpdir()) + path.sep + 'zwanga-jobs-smoke-')
    ) {
      // Transient EPERM/EBUSY locks (e.g. antivirus) are retried, never ignored.
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  }
}
module.exports = { workerProcessSmoke };
