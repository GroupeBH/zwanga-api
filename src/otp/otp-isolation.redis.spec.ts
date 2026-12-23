import { createClient } from 'redis';
import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../common/services/redis.service';
import { OtpService } from './otp.service';
import { MobishastraOtpService } from './mobishastra-otp.service';
import { MobishastraOtpPurpose, OtpPurpose } from './otp.types';
import { reserveOtpSend } from './otp-send-budget';

// Only the password-protected disposable server started by run-otp-redis.cjs.
const enabled = Boolean(process.env.OTP_TEST_REDIS_PORT && process.env.OTP_TEST_REDIS_PASSWORD);
(enabled ? describe : describe.skip)('OTP isolation on disposable Redis', () => {
  const client = createClient({ socket: {
    host: '127.0.0.1', port: Number(process.env.OTP_TEST_REDIS_PORT), reconnectStrategy: false,
  }, password: process.env.OTP_TEST_REDIS_PASSWORD });
  const redis = Object.create(RedisService.prototype) as RedisService;
  Object.assign(redis, { client });
  const phone = '243900000000';
  const hash = createHash('sha256').update(phone).digest('hex');
  const key = (purpose: OtpPurpose) => `otp:challenge:v1:${purpose}:${hash}`;
  const total = 'otp:{send-budget}:global-day';
  const context = 'a'.repeat(64);
  const config = new ConfigService({ OTP_PROVIDER: 'mobishastra', OTP_SEND_GLOBAL_DAILY_LIMIT: 10,
    OTP_CODE_HMAC_SECRET: 'test-only-hmac-key-for-isolated-redis' });
  const sms = { assertConfigured: jest.fn(),
    sendCode: jest.fn<Promise<void>, [string, string, MobishastraOtpPurpose?]>().mockResolvedValue(undefined) };
  const local = new MobishastraOtpService(config, redis, sms as any);
  const keccel = { sendOtp: jest.fn().mockResolvedValue({ success: true }),
    verifyOtp: jest.fn().mockResolvedValue({ valid: true }) };
  const service = (provider = 'mobishastra') => new OtpService(
    new ConfigService({ OTP_PROVIDER: provider, OTP_SEND_GLOBAL_DAILY_LIMIT: 10 }), redis, keccel as any, local);
  const code = () => sms.sendCode.mock.calls.at(-1)![1];
  beforeAll(async () => { client.on('error', () => {}); await client.connect(); });
  beforeEach(async () => {
    for await (const batch of client.scanIterator({ MATCH: 'otp:*' })) await client.del(batch);
    jest.clearAllMocks();
    sms.sendCode.mockResolvedValue(undefined);
    keccel.sendOtp.mockResolvedValue({ success: true });
    keccel.verifyOtp.mockResolvedValue({ valid: true });
  });
  afterAll(async () => { if (client.isOpen) await client.quit(); });

  it.each(['cooldown', 'hour', 'day'])('exhausting the public %s quota does not block a financial OTP', async window => {
    await client.set(`otp:{send-budget}:${window}:${hash}`, '10', { EX: 3600 });
    const otp = service();
    await expect(otp.sendOtp(phone)).rejects.toMatchObject({ status: 429 });
    expect(sms.sendCode).not.toHaveBeenCalled();
    await otp.sendOtp(phone, 'admin_finance', context);
    expect(await otp.verifyOtp(phone, code(), 'admin_finance', context)).toMatchObject({ valid: true });
    expect(await client.get(total)).toBe('1');
  });

  it('retains finance and public OTPs independently, with no TTL or context reset', async () => {
    const otp = service();
    await otp.sendOtp(phone, 'admin_finance', context);
    const financeCode = code(), financeSnapshot = await client.get(key('admin_finance'));
    await client.pExpire(key('admin_finance'), 30000);
    await otp.sendOtp(`+${phone}`);
    const publicCode = code();
    expect(await client.get(key('admin_finance'))).toBe(financeSnapshot);
    expect(await client.pTTL(key('admin_finance'))).toBeLessThanOrEqual(30000);
    expect(await otp.verifyOtp(phone, publicCode)).toMatchObject({ valid: true });
    expect(await otp.verifyOtp(phone, financeCode, 'admin_finance', 'b'.repeat(64))).toMatchObject({ valid: false });
    expect(await otp.verifyOtp(phone, financeCode, 'admin_finance', context)).toMatchObject({ valid: true });
    expect(await otp.verifyOtp(phone, financeCode, 'admin_finance', context)).toMatchObject({ valid: false });
  });

  it('public recovery preserves a pending authenticated PIN change', async () => {
    const otp = service();
    await otp.sendOtp(phone, 'pin_change');
    const changeCode = code();
    await otp.sendOtp(phone, 'pin_reset');
    const resetCode = code();
    expect(await otp.verifyOtp(phone, resetCode, 'pin_reset')).toMatchObject({ valid: true });
    expect(await otp.verifyOtp(phone, changeCode, 'pin_change')).toMatchObject({ valid: true });
  });

  it('a failed public SMS leaves the financial challenge usable', async () => {
    const otp = service();
    await otp.sendOtp(phone, 'admin_finance', context);
    const financeCode = code(), snapshot = await client.get(key('admin_finance'));
    sms.sendCode.mockRejectedValueOnce(new Error('simulated timeout'));
    await expect(otp.sendOtp(phone)).rejects.toMatchObject({ status: 503 });
    expect(await client.get(key('admin_finance'))).toBe(snapshot);
    expect(await client.exists(key('phone_verification'))).toBe(0);
    expect(await client.get(total)).toBe('2'); // Ambiguous paid sends are not refunded.
    expect(await otp.verifyOtp(phone, financeCode, 'admin_finance', context)).toMatchObject({ valid: true });
  });

  it.each(['phone_verification', 'pin_reset'] as const)('Keccel %s cannot invalidate protected bootstrap', async purpose => {
    const otp = service('keccel');
    await otp.sendOtp(phone, 'admin_bootstrap');
    const snapshot = await client.get(key('admin_bootstrap'));
    await expect(otp.sendOtp(phone, purpose)).rejects.toMatchObject({
      status: 409, response: { code: 'OTP_SECURITY_CHECK_IN_PROGRESS' },
    });
    expect(await client.get(key('admin_bootstrap'))).toBe(snapshot);
    expect(await client.get(total)).toBe('1');
    expect(keccel.sendOtp).toHaveBeenCalledTimes(1);
    expect(await otp.verifyOtp(phone, '123456', 'admin_bootstrap')).toMatchObject({ valid: true });
  });

  it('a Keccel public send cannot invalidate a Mobishastra financial code', async () => {
    const otp = service('keccel');
    await otp.sendOtp(phone, 'admin_finance', context);
    const financeCode = code();
    await otp.sendOtp(phone);
    expect(await otp.verifyOtp(phone, '12345')).toMatchObject({ valid: true });
    expect(await otp.verifyOtp(phone, financeCode, 'admin_finance', context)).toMatchObject({ valid: true });
    expect(keccel.verifyOtp).toHaveBeenCalledTimes(1);
  });

  it('can continue public Keccel sends after protected challenge expiration', async () => {
    const otp = service('keccel');
    await otp.sendOtp(phone, 'admin_bootstrap');
    await client.pExpire(key('admin_bootstrap'), 0);
    await otp.sendOtp(phone);
    expect(await otp.verifyOtp(phone, '12345')).toMatchObject({ valid: true });
  });

  it('preserves the legacy spend counter and the hard total ceiling', async () => {
    await client.set(total, '9', { EX: 3600 });
    await expect(reserveOtpSend(redis, config, phone)).rejects.toMatchObject({ status: 429 });
    await reserveOtpSend(redis, config, phone, 'admin_finance');
    await expect(reserveOtpSend(redis, config, '243900000001', 'admin_finance')).rejects.toMatchObject({ status: 429 });
    expect(await client.get(total)).toBe('10');
    expect(await client.pTTL(total)).toBeLessThanOrEqual(3600000);
  });

  it('a self-service PIN change cannot consume the reserve or an admin phone quota', async () => {
    await reserveOtpSend(redis, config, phone, 'pin_change');
    await reserveOtpSend(redis, config, phone, 'admin_bootstrap');
    expect(await client.get(total)).toBe('2');
    await client.set(total, '8', { EX: 3600 });
    await expect(reserveOtpSend(redis, config, '243900000001', 'pin_change')).rejects.toMatchObject({ status: 429 });
    await reserveOtpSend(redis, config, '243900000001', 'admin_finance');
    expect(await client.get(total)).toBe('9');
  });

  it('atomically limits concurrent public requests and keeps the reserve for protected use', async () => {
    const publicResults = await Promise.allSettled(Array.from({ length: 30 }, (_, i) =>
      reserveOtpSend(redis, config, `public-${i}`)));
    expect(publicResults.filter(result => result.status === 'fulfilled')).toHaveLength(8);
    expect(await client.get(total)).toBe('8');
    const protectedResults = await Promise.allSettled(Array.from({ length: 30 }, (_, i) =>
      reserveOtpSend(redis, config, `protected-${i}`, 'admin_finance')));
    expect(protectedResults.filter(result => result.status === 'fulfilled')).toHaveLength(2);
    for (const result of [...publicResults, ...protectedResults]) {
      if (result.status === 'rejected') expect(result.reason.status).toBe(429);
    }
    expect(await client.get(total)).toBe('10');
    expect(await client.pTTL(total)).toBeGreaterThan(86000000);
    // Denied attempts charge none of the other counters.
    const counters: string[] = [];
    for await (const counter of client.scanIterator({ MATCH: 'otp:{send-budget}:*' })) counters.push(counter);
    expect(counters).toHaveLength(31); // 10 successful requests * 3 phone keys + shared total.
  });
});
