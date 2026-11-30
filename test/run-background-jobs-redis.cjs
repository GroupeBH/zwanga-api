'use strict';
// Own disposable loopback Redis. Never load .env, use existing Redis, or send SMS.
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const { join } = require('node:path');
const { createClient } = require('redis');
const { randomBytes } = require('node:crypto');
const { minimalEnvironment } = require('./load/isolation.cjs');
const root = join(__dirname, '..');
const e2e = process.argv.includes('--e2e');
const profileNames = process.argv.includes('--profile-names');
const postgresRequired = e2e || profileNames;
let server, client;
async function main() {
  if (postgresRequired && !process.env.AUDIT_TEST_POSTGRES_BIN)
    throw new Error('Explicit disposable PostgreSQL binaries required');
  const port = await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const selected = probe.address().port;
      probe.close(() => resolve(selected));
    });
  });
  const password = randomBytes(24).toString('hex');
  const config = `bind 127.0.0.1\nport ${port}\nsave ""\nappendonly no\nprotected-mode yes\nrequirepass ${password}\nmaxmemory 64mb\nmaxmemory-policy noeviction\n`;
  server =
    process.platform === 'win32'
      ? spawn('wsl.exe', ['-d', 'Ubuntu', '--exec', 'redis-server', '-'], {
          env: minimalEnvironment(),
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'ignore'],
        })
      : spawn('redis-server', ['-'], {
          env: minimalEnvironment(),
          stdio: ['pipe', 'ignore', 'ignore'],
        });
  let launchError;
  server.once('error', (error) => {
    launchError = error;
  });
  server.stdin.on('error', (error) => {
    launchError = error;
  });
  server.stdin.end(config);
  client = createClient({
    socket: {
      host: '127.0.0.1',
      port,
      connectTimeout: 1000,
      reconnectStrategy: false,
    },
    password,
  });
  client.on('error', () => {});
  for (let attempt = 0; attempt < 40; attempt++) {
    if (launchError || server.exitCode !== null)
      throw new Error('Disposable Redis startup failed');
    try {
      await client.connect();
      break;
    } catch {
      if (attempt === 39) throw new Error('Disposable Redis unavailable');
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const child = spawn(
    process.execPath,
    [
      '--max-old-space-size=768',
      join(root, 'node_modules/jest/bin/jest.js'),
      '--runInBand',
      '--detectOpenHandles',
      '--runTestsByPath',
      ...(profileNames ? [
        'src/users/profile-name/profile-name.policy.spec.ts',
        'src/users/profile-name/profile-name-notification.spec.ts',
        'src/users/profile-name/profile-name-review.postgres.spec.ts',
        'src/auth/driver-signup.spec.ts', 'src/users/legal-identity.spec.ts',
        'src/users/registration-phone.policy.spec.ts',
        'src/background-jobs/worker.module.spec.ts', 'src/background-jobs/jobs.redis.spec.ts',
        'src/notifications/notification-preparation.spec.ts',
        'src/notifications/ride-progress-outbox.spec.ts',
        'src/notifications/trip-reminder-delivery.spec.ts',
        'src/notifications/native-android-driver-push.spec.ts',
        'src/notifications/passenger-ride-sound.spec.ts',
      ] : [e2e
        ? 'src/background-jobs/jobs.e2e.spec.ts'
        : 'src/background-jobs/jobs.redis.spec.ts']),
    ],
    {
      cwd: root,
      windowsHide: true,
      stdio: 'inherit',
      env: minimalEnvironment({
        NODE_ENV: 'test',
        TZ: 'UTC',
        AWS_EC2_METADATA_DISABLED: 'true',
        JOBS_TEST_REDIS_URL: `redis://:${password}@127.0.0.1:${port}/0`,
        ...(profileNames ? { NODE_OPTIONS: '--require=' + JSON.stringify(join(root, 'test/account-phone-network-guard.cjs')) } : {}),
        ...(postgresRequired
          ? {
              AUDIT_TEST_POSTGRES_BIN: process.env.AUDIT_TEST_POSTGRES_BIN,
              ...(process.env.JOBS_E2E_CHROME
                ? { JOBS_E2E_CHROME: process.env.JOBS_E2E_CHROME }
                : {}),
            }
          : {}),
      }),
    },
  );
  const deadline = setTimeout(
    () => {
      console.error('Jobs test process timeout');
      child.kill();
    },
    postgresRequired ? 300000 : 120000,
  );
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => resolve(code ?? 1));
    });
  } finally {
    clearTimeout(deadline);
  }
}
main()
  .catch(() => {
    console.error('Isolated jobs test failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    if (client?.isOpen) {
      await client.sendCommand(['SHUTDOWN', 'NOSAVE']).catch(() => {});
      if (client.isOpen) await client.disconnect();
    }
    server?.kill();
  });
