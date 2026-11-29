'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { minimalEnvironment } = require('../load/isolation.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function workerProcessSmoke(dbOptions, redisUrl, allowHealthPort) {
  // Fixed production health port: abort if another user's process owns it.
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(5201, '127.0.0.1', () => probe.close(resolve));
  });
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'zwanga-jobs-smoke-'),
  );
  let child;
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
        path.resolve(__dirname, '../../dist/background-jobs/main.js'),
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
          BULLMQ_PREFIX: 'jobs-process-smoke',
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
    const exited = new Promise((resolve) =>
      child.once('exit', (code) => resolve(code)),
    );
    allowHealthPort(5201);
    let healthy = false;
    for (let i = 0; i < 100; i++) {
      if (launchError || child.exitCode !== null)
        throw new Error(
          'Worker process failed: ' + output.join('').slice(-2200),
        );
      try {
        const res = await fetch('http://127.0.0.1:5201/health/live', {
          signal: AbortSignal.timeout(500),
        });
        healthy = res.status === 200 && (await res.text()) === 'ok';
      } catch {
        /* bounded boot wait */
      }
      if (healthy) break;
      await sleep(150);
    }
    if (!healthy) throw new Error('Worker health never became ready');
    if (
      (await fetch('http://127.0.0.1:5201/admin/sms-marketing/status'))
        .status !== 404
    )
      throw new Error('Unexpected business route on worker');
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
    child.send('test-sigterm');
    let deadline;
    const code = await Promise.race([
      exited,
      new Promise((resolve) => {
        deadline = setTimeout(() => resolve('timeout'), 15000);
      }),
    ]).finally(() => clearTimeout(deadline));
    if (code !== 0)
      throw new Error('Worker did not drain and exit cleanly: ' + code);
    return {
      health: 200,
      businessRoute: 404,
      exitCode: code,
      emfEvents: metrics.length,
    };
  } finally {
    if (child && child.exitCode === null) child.kill();
    if (
      path
        .resolve(directory)
        .startsWith(path.resolve(os.tmpdir()) + path.sep + 'zwanga-jobs-smoke-')
    ) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
}
module.exports = { workerProcessSmoke };
