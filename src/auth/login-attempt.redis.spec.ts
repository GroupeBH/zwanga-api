import { createClient } from 'redis';
import { UnauthorizedException } from '@nestjs/common';
import { RedisService } from '../common/services/redis.service';
import { loginAttemptKeys, protectAdminPasswordChange, protectPasswordLogin } from './login-attempt';
import { ACQUIRE_LOGIN_ATTEMPT, FINISH_LOGIN_ATTEMPT } from './login-attempt.scripts';
import { resetRecoveredLoginProtection } from './login-recovery';
import { loginAccountLimitKey } from './login-account-limits';
import { RedisThrottlerStorage } from '../common/services/redis-throttler.storage';

// Only the disposable, password-protected loopback server from run-otp-redis.cjs.
const enabled = Boolean(process.env.OTP_TEST_REDIS_PORT && process.env.OTP_TEST_REDIS_PASSWORD);
(enabled ? describe : describe.skip)('login failures on disposable Redis', () => {
  const options = { socket: { host: '127.0.0.1', port: Number(process.env.OTP_TEST_REDIS_PORT),
    reconnectStrategy: false as const }, password: process.env.OTP_TEST_REDIS_PASSWORD };
  const clients = [createClient(options), createClient(options)];
  const [client] = clients;
  const replicas = clients.map(connection => ({ getClient: () => connection }) as unknown as RedisService);
  const phone = '+243900000000';
  const keys = loginAttemptKeys(phone);
  const reject = async () => { throw new UnauthorizedException('Invalid credentials'); };
  const run = (verify: () => Promise<any> = reject, replica = 0, identity = phone) =>
    protectPasswordLogin(replicas[replica], identity, verify);
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
  };
  beforeAll(async () => {
    for (const connection of clients) { connection.on('error', () => {}); await connection.connect(); }
  });
  beforeEach(async () => {
    // This prefix exists only on this isolated server; no application Redis.
    for await (const key of client.scanIterator({ MATCH: 'auth:login:v1:*' })) await client.del(key);
  });
  afterAll(async () => { for (const connection of clients) if (connection.isOpen) await connection.quit(); });

  it('accumulates failures across replicas/formats and increases delay to a bounded 15 minutes', async () => {
    const identities = [phone, '0900000000', '00243900000000'];
    for (let failure = 1; failure <= 15; failure++) {
      const delay = failure < 5 ? 0 : Math.min(30 * 2 ** (failure - 5), 900);
      const result = run(reject, failure % 2, identities[failure % 3]);
      if (delay === 0) await expect(result).rejects.toMatchObject({ status: 401 });
      else await expect(result).rejects.toMatchObject({ status: 429, response: { retryAfterSeconds: delay } });
      expect(await client.get(keys[0])).toBe(String(Math.min(failure, 10)));
      expect(await client.pTTL(keys[0])).toBeGreaterThan(86390000);
      expect(await client.exists(keys[2])).toBe(0);
      if (delay) {
        expect(await client.pTTL(keys[1])).toBeLessThanOrEqual(delay * 1000);
        expect(await client.pTTL(keys[1])).toBeGreaterThan(delay * 1000 - 5000);
        // Advance only this test's cooldown, never sleep for production delays.
        await client.pExpire(keys[1], 0);
      }
    }
  });

  it('does not refresh either TTL or count when blocked, even across replicas', async () => {
    await client.set(keys[0], '5', { PX: 60000 });
    await client.set(keys[1], '1', { PX: 20000 });
    const before = await Promise.all(keys.slice(0, 2).map(key => client.pTTL(key)));
    const verify = jest.fn(async () => 'must not run');
    const results = await Promise.allSettled(Array.from({ length: 30 }, (_, index) => run(verify, index % 2)));
    expect(results.every(item => item.status === 'rejected' && item.reason.getStatus() === 429)).toBe(true);
    expect(verify).not.toHaveBeenCalled(); expect(await client.get(keys[0])).toBe('5');
    for (let index = 0; index < 2; index++) expect(await client.pTTL(keys[index])).toBeLessThanOrEqual(before[index]);
  });

  it('allows only one credential verification in flight across replicas', async () => {
    const started = deferred(), finish = deferred();
    const held = run(async () => { started.resolve(); await finish.promise; return reject(); })
      .catch(error => error);
    await started.promise;
    const verify = jest.fn(reject);
    const results = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => run(verify, i % 2)));
    expect(results.every(item => item.status === 'rejected' && item.reason.getStatus() === 429)).toBe(true);
    expect(verify).not.toHaveBeenCalled();
    expect(await client.get(keys[0])).toBeNull();
    finish.resolve(); expect((await held).getStatus()).toBe(401);
    expect(await client.get(keys[0])).toBe('1');
  });

  it('does not serialize or block unrelated accounts', async () => {
    const started = deferred(), finish = deferred();
    const held = run(async () => { started.resolve(); await finish.promise; return 'first'; });
    await started.promise;
    try {
      await expect(run(async () => 'other', 1, '+243900000001')).resolves.toBe('other');
      expect(await client.exists(keys[2])).toBe(1);
    } finally { finish.resolve(); await held; }
  });

  it('shares real failed guesses between login and authenticated admin password changes', async () => {
    for (let attempt = 0; attempt < 4; attempt++) await expect(run()).rejects.toMatchObject({ status: 401 });
    await expect(protectAdminPasswordChange(replicas[1], { id: 'admin', phone: '0900000000' }, reject))
      .rejects.toMatchObject({ status: 429, response: { retryAfterSeconds: 30 } });
    const compare = jest.fn(async () => true);
    await expect(protectAdminPasswordChange(replicas[0], { id: 'admin', phone }, compare))
      .rejects.toMatchObject({ status: 429 });
    await expect(run(compare)).rejects.toMatchObject({ status: 429 });
    expect(compare).not.toHaveBeenCalled(); expect(await client.get(keys[0])).toBe('5');
    await client.pExpire(keys[1], 0);
    await expect(protectAdminPasswordChange(replicas[1], { id: 'admin', phone }, compare)).resolves.toBe(true);
    expect(await client.exists(keys)).toBe(0);
  });

  it('shares the same verifier lease with an admin password change in flight', async () => {
    const started = deferred(), finish = deferred();
    const change = protectAdminPasswordChange(replicas[1], { id: 'admin', phone }, async () => {
      started.resolve(); await finish.promise;
    });
    await started.promise;
    try { await expect(run()).rejects.toMatchObject({ status: 429 }); }
    finally { finish.resolve(); await change; }
    expect(await client.exists(keys)).toBe(0);
  });

  it('resets only progressive counters after success, not legacy quotas or recovery proofs', async () => {
    const unrelated = ['login:86400000:test-only', 'auth:pin-reset:test-only'];
    for (const key of unrelated) await client.set(key, 'preserve', { EX: 60 });
    await client.set(keys[0], '4', { EX: 60 });
    await expect(run(async () => ({ id: 'verified' }))).resolves.toEqual({ id: 'verified' });
    expect(await client.exists(keys)).toBe(0);
    for (const key of unrelated) { expect(await client.get(key)).toBe('preserve'); await client.del(key); }
  });

  it('a proven recovery clears both lockouts and the old daily quota, not other accounts/IP/OTP keys', async () => {
    const limit = new RedisThrottlerStorage(replicas[0]);
    const quotaKeys = [900000, 86400000].map(window => `throttle:v2:${loginAccountLimitKey(phone, window)}`);
    const untouched = [
      ...loginAttemptKeys('+243900000001'),
      `throttle:v2:${loginAccountLimitKey('+243900000001')}`,
      'throttle:v2:ip-test-only', 'auth:pin-reset:test-only',
    ];
    try {
      for (const key of untouched) await client.set(key, 'preserve', { EX: 60 });
      for (const key of quotaKeys) await client.set(key, '61', { PX: 86400000 });
      await client.set(keys[0], '10', { EX: 86400 });
      await client.set(keys[1], '1', { EX: 900 });
      await expect(run()).rejects.toMatchObject({ status: 429 });
      await resetRecoveredLoginProtection(replicas[1], '0900000000');
      expect(await client.exists([...keys, ...quotaKeys])).toBe(0);
      expect(await limit.increment(loginAccountLimitKey(phone), 900000)).toMatchObject({ totalHits: 1 });
      await expect(run(async () => 'recovered')).resolves.toBe('recovered');
      for (const key of untouched) expect(await client.get(key)).toBe('preserve');
    } finally { await client.del([...untouched, ...quotaKeys]); }
  });

  it.each(['success', 'failure'])('recovery fences an in-flight old %s and preserves the new verifier', async mode => {
    const started = deferred(), finish = deferred(), newStarted = deferred(), newFinish = deferred();
    const old = run(async () => {
      started.resolve(); await finish.promise;
      if (mode === 'failure') return reject();
      return 'old credential';
    }).catch(error => error);
    await started.promise;
    await resetRecoveredLoginProtection(replicas[1], phone);
    const current = run(async () => { newStarted.resolve(); await newFinish.promise; return 'new credential'; }, 1);
    await newStarted.promise;
    const owner = await client.get(keys[2]);
    try {
      finish.resolve(); expect((await old).getStatus()).toBe(503);
      expect(await client.get(keys[2])).toBe(owner);
      expect(await client.get(keys[0])).toBeNull();
    } finally { newFinish.resolve(); await expect(current).resolves.toBe('new credential'); }
  });

  it('does not count an infrastructure failure or prevent the next attempt', async () => {
    await client.set(keys[0], '3', { PX: 60000 });
    const error = new Error('SQL unavailable');
    await expect(run(async () => { throw error; })).rejects.toBe(error);
    expect(await client.get(keys[0])).toBe('3'); expect(await client.exists(keys[2])).toBe(0);
    expect(await client.pTTL(keys[0])).toBeLessThanOrEqual(60000);
    await expect(run(async () => 'valid')).resolves.toBe('valid');
  });

  it('allows normal recovery after the failure counter expires', async () => {
    await client.set(keys[0], '4', { EX: 60 }); await client.pExpire(keys[0], 0);
    await expect(run()).rejects.toMatchObject({ status: 401 });
    expect(await client.get(keys[0])).toBe('1');
  });

  it('an expired verifier cannot complete or unlock a newer verifier', async () => {
    const oldStarted = deferred(), oldFinish = deferred(), newStarted = deferred(), newFinish = deferred();
    const old = run(async () => { oldStarted.resolve(); await oldFinish.promise; return 'old credentials'; }).catch(error => error);
    await oldStarted.promise;
    await client.pExpire(keys[2], 0);
    const newer = run(async () => { newStarted.resolve(); await newFinish.promise; return 'current credentials'; }, 1);
    await newStarted.promise; const newOwner = await client.get(keys[2]);
    oldFinish.resolve(); expect((await old).getStatus()).toBe(503);
    expect(await client.get(keys[2])).toBe(newOwner);
    newFinish.resolve(); await expect(newer).resolves.toBe('current credentials');
  });

  it.each(['success', 'failure', 'abort'])('a stale %s never mutates a newer failure state or lease', async mode => {
    await client.set(keys[0], '5', { EX: 60 });
    await client.set(keys[1], '1', { EX: 30 });
    await client.set(keys[2], 'new-owner', { EX: 60 });
    expect(await client.eval(FINISH_LOGIN_ATTEMPT, { keys, arguments: ['old-owner', mode] })).toBe(-1);
    expect(await client.mGet(keys)).toEqual(['5', '1', 'new-owner']);
  });

  it.each(['failure', 'cooldown', 'lease'])('fails closed on a persistent malformed %s key', async kind => {
    const index = ['failure', 'cooldown', 'lease'].indexOf(kind);
    await client.set(keys[index], '1');
    const verify = jest.fn(async () => 'not allowed');
    await expect(run(verify)).rejects.toMatchObject({ status: 503 });
    expect(verify).not.toHaveBeenCalled();
  });

  it.each(['not-a-number', '-1', '1.5', '11'])('fails closed on an invalid count %s', async value => {
    await client.set(keys[0], value, { EX: 60 });
    await expect(run()).rejects.toMatchObject({ status: 503 });
    expect(await client.exists(keys[2])).toBe(0);
  });

  it('bounds the abandoned verification lease to two minutes', async () => {
    expect(await client.eval(ACQUIRE_LOGIN_ATTEMPT, { keys, arguments: ['crashed-instance'] })).toBe(0);
    expect(await client.pTTL(keys[2])).toBeGreaterThan(119000);
    expect(await client.pTTL(keys[2])).toBeLessThanOrEqual(120000);
    await client.pExpire(keys[2], 0);
    await expect(run(async () => 'recovered')).resolves.toBe('recovered');
  });
});
