'use strict';

// No .env, app server, database, provider credentials or paid SMS. One disposable
// password-protected loopback Redis, no persistence; automatically shut down.
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const { join } = require('node:path');
const { createClient } = require('redis');
const { randomBytes } = require('node:crypto');
const { minimalEnvironment } = require('./load/isolation.cjs');
const root = join(__dirname, '..');
let server, client;

async function main() {
  const port = await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const chosen = probe.address().port;
      probe.close(() => resolve(chosen));
    });
  });
  const password = randomBytes(24).toString('hex');
  // Read configuration on stdin: WSL must not reinterpret the empty --save
  // argument, and the ephemeral password must not appear in process arguments.
  const config = `bind 127.0.0.1\nport ${port}\nsave ""\nappendonly no\nprotected-mode yes\nrequirepass ${password}\nmaxmemory 32mb\nmaxmemory-policy noeviction\n`;
  server = process.platform === 'win32'
    ? spawn('wsl.exe', ['-d', 'Ubuntu', '--exec', 'redis-server', '-'], { env: minimalEnvironment(), windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    : spawn('redis-server', ['-'], { env: minimalEnvironment(), stdio: ['pipe', 'ignore', 'ignore'] });
  let launchError;
  server.once('error', error => { launchError = error; });
  server.stdin.on('error', error => { launchError = error; });
  server.stdin.end(config);
  client = createClient({ socket: { host: '127.0.0.1', port, connectTimeout: 1000, reconnectStrategy: false }, password });
  client.on('error', () => {});
  for (let attempt = 0; attempt < 60; attempt++) {
    if (launchError) throw launchError;
    if (server.exitCode !== null) throw new Error('Isolated Redis exited before readiness.');
    try { await client.connect(); break; }
    catch (error) { if (attempt === 59) throw error; await new Promise(resolve => setTimeout(resolve, 500)); }
  }
  if (await client.ping() !== 'PONG') throw new Error('Isolated Redis failed to start.');
  const child = spawn(process.execPath, [join(root, 'node_modules/jest/bin/jest.js'), '--runInBand', '--runTestsByPath',
    'src/otp/mobishastra-otp.redis.spec.ts', 'src/otp/otp-isolation.redis.spec.ts',
    'src/auth/login-attempt.redis.spec.ts', 'src/admin/shared-limits.redis.spec.ts',
    'src/payments/payment-failover.redis.spec.ts'], {
    cwd: root, windowsHide: true, stdio: 'inherit', env: minimalEnvironment({
      NODE_ENV: 'test', TZ: 'UTC', AWS_EC2_METADATA_DISABLED: 'true',
      OTP_TEST_REDIS_PORT: String(port), OTP_TEST_REDIS_PASSWORD: password,
    }),
  });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject); child.once('exit', code => resolve(code ?? 1));
  });
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  if (client?.isOpen) {
    await client.sendCommand(['SHUTDOWN', 'NOSAVE']).catch(() => {});
    if (client.isOpen) await client.disconnect();
  }
  server?.kill();
});
