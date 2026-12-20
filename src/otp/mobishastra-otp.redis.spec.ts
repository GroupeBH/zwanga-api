import { createClient } from 'redis';
import { createHash, createHmac } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../common/services/redis.service';
import { KeccelOtpService } from '../keccel-otp/keccel-otp.service';
import { MobishastraSmsService } from './mobishastra-sms.service';
import { MobishastraOtpService } from './mobishastra-otp.service';
import { MobishastraChallenge, MobishastraOtpPurpose } from './otp.types';
import { AuthService } from '../auth/auth.service';
import { UserRole, UserStatus } from '../users/entities/user.entity';
import { OtpService } from './otp.service';

const enabled = Boolean(
  process.env.OTP_TEST_REDIS_PORT && process.env.OTP_TEST_REDIS_PASSWORD,
);
// Run only via test/run-otp-redis.cjs, never the application's Redis.
(enabled ? describe : describe.skip)(
  'Mobishastra OTP on disposable Redis',
  () => {
    const phone = '243900000000';
    const key = `otp:challenge:v1:phone_verification:${createHash('sha256').update(phone).digest('hex')}`;
    const budgetKey = `otp:{send-budget}:cooldown:${createHash('sha256').update(phone).digest('hex')}`;
    const protectedBudgetKey = budgetKey.replace(':cooldown:', ':protected:cooldown:');
    const accountBudgetKey = budgetKey.replace(':cooldown:', ':account:cooldown:');
    const client = createClient({
      socket: {
        host: '127.0.0.1',
        port: Number(process.env.OTP_TEST_REDIS_PORT),
        reconnectStrategy: false,
      },
      password: process.env.OTP_TEST_REDIS_PASSWORD,
    });
    const redis = Object.create(RedisService.prototype) as RedisService;
    Object.assign(redis, { client });
    const config = new ConfigService({
      OTP_PROVIDER: 'mobishastra',
      OTP_CODE_HMAC_SECRET: 'test-only-hmac-secret-32-bytes-minimum',
      OTP_SEND_COOLDOWN_SECONDS: 1,
    });
    const sms = {
      assertConfigured: jest.fn(),
      sendCode: jest
        .fn<Promise<void>, [string, string, MobishastraOtpPurpose?]>()
        .mockResolvedValue(undefined),
    };
    const local = new MobishastraOtpService(
      config,
      redis,
      sms as unknown as MobishastraSmsService,
    );
    const keccel = { sendOtp: jest.fn(), verifyOtp: jest.fn() };
    const otp = new OtpService(
      config,
      redis,
      keccel as unknown as KeccelOtpService,
      local,
    );
    const lastCode = () => sms.sendCode.mock.calls.at(-1)![1];
    const snapshot = async () =>
      (await redis.get<MobishastraChallenge>(key)) as MobishastraChallenge;
    beforeAll(async () => {
      client.on('error', () => {});
      await client.connect();
    });
    beforeEach(async () => {
      // Only known test keys in a fresh disposable server; no broad FLUSHDB.
      for await (const batch of client.scanIterator({ MATCH: 'otp:*' }))
        await client.del(batch);
      jest.clearAllMocks();
      sms.sendCode.mockResolvedValue(undefined);
    });
    it('shares the public cooldown and distinct-number cap before lookup without consuming paid SMS', async () => {
      const service = new OtpService(
        new ConfigService({ OTP_PUBLIC_IP_DISTINCT_HOURLY_LIMIT: '2' }), redis, keccel as any, local,
      );
      const ip = '192.0.2.10';
      const results = await Promise.allSettled(['0900000000', '+243900000000', '00243900000000']
        .map(number => service.reservePublicRequest(number, ip)));
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      await service.reservePublicRequest('0900000001', ip);
      await expect(service.reservePublicRequest('0900000002', ip)).rejects.toMatchObject({ status: 429 });
      await service.reservePublicRequest('0900000002', '192.0.2.11');
      expect(await client.exists('otp:{send-budget}:global-day')).toBe(0);
      expect(sms.sendCode).not.toHaveBeenCalled();
    });

    afterAll(async () => {
      if (client.isOpen) await client.quit();
    });

    it('round-trips five digits, retains the original 15-minute deadline and consumes the proof once', async () => {
      expect(await otp.sendOtp(`+${phone}`)).toMatchObject({
        success: true,
        codeLength: 5,
      });
      const initialTtl = await client.pTTL(key);
      expect(initialTtl).toBeGreaterThan(890000);
      expect(initialTtl).toBeLessThanOrEqual(900000);
      const sent = await snapshot();
      // Assert the complete persisted schema: neither OTP nor SMS body can hide
      // in a newly added property. Only a purpose/phone/challenge-bound HMAC.
      expect(sent).toEqual({
        provider: 'mobishastra',
        purpose: 'phone_verification',
        requestId: sent.requestId,
        state: 'sent',
        attemptsRemaining: 5,
        codeHash: createHmac(
          'sha256',
          config.get<string>('OTP_CODE_HMAC_SECRET')!,
        )
          .update(
            JSON.stringify([
              'phone_verification',
              phone,
              sent.requestId,
              lastCode(),
            ]),
          )
          .digest('hex'),
      });
      const result = await otp.verifyOtp(`+${phone}`, lastCode());
      expect(result.valid).toBe(true);
      expect(result.verificationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await client.pTTL(key)).toBeLessThanOrEqual(initialTtl);
      expect(await snapshot()).toEqual({
        provider: 'mobishastra',
        purpose: 'phone_verification',
        requestId: sent.requestId,
        state: 'verified',
        attemptsRemaining: 5,
        proofHash: createHash('sha256')
          .update(JSON.stringify([phone, result.verificationToken]))
          .digest('hex'),
      });
      expect(await otp.verifyOtp(`+${phone}`, lastCode())).toEqual({
        valid: false,
        status: 'INVALID',
      });
      expect(
        await otp.consumePhoneVerificationProof(
          '+243900000001',
          result.verificationToken!,
        ),
      ).toBe(false);
      expect(
        await otp.consumePhoneVerificationProof(`+${phone}`, 'x'.repeat(43)),
      ).toBe(false);
      expect(
        await otp.consumePhoneVerificationProof(
          '0900000000',
          result.verificationToken!,
        ),
      ).toBe(true);
      expect(
        await otp.consumePhoneVerificationProof(
          `+${phone}`,
          result.verificationToken!,
        ),
      ).toBe(false);
      expect(keccel.verifyOtp).not.toHaveBeenCalled();
    });

    it.each(['pin_reset', 'pin_change'] as const)(
      'consumes a %s code once, never as a phone proof or another PIN purpose',
      async (purpose) => {
        const pinKey = key.replace('phone_verification', purpose);
        await otp.sendOtp(phone, purpose);
        expect(lastCode()).toMatch(/^\d{6}$/);
        const stored = (await redis.get<MobishastraChallenge>(pinKey))!;
        expect(
          await local.verify(
            phone,
            lastCode(),
            pinKey,
            stored,
            'phone_verification',
          ),
        ).toEqual({ valid: false, status: 'INVALID' });
        const other = purpose === 'pin_reset' ? 'pin_change' : 'pin_reset';
        expect(
          await local.verify(phone, lastCode(), pinKey, stored, other),
        ).toEqual({ valid: false, status: 'INVALID' });
        const results = await Promise.all(
          Array.from({ length: 20 }, () =>
            local.verify(phone, lastCode(), pinKey, stored, purpose),
          ),
        );
        expect(results.filter((result) => result.valid)).toHaveLength(1);
        expect(results.find((result) => result.valid)).toEqual({
          valid: true,
          status: 'VALID',
        });
        expect(await client.exists(pinKey)).toBe(0);
      },
    );

    it.each(['pin_reset', 'pin_change'] as const)(
      'expires %s and enforces five attempts without renewing the TTL',
      async (purpose) => {
        const pinKey = key.replace('phone_verification', purpose);
        await otp.sendOtp(phone, purpose);
        await client.pExpire(pinKey, 30000);
        for (let attempt = 0; attempt < 5; attempt++) {
          expect(await otp.verifyOtp(phone, '000000', purpose)).toEqual({
            valid: false,
            status: 'INVALID',
          });
          if (attempt < 4)
            expect(await client.pTTL(pinKey)).toBeLessThanOrEqual(30000);
        }
        expect(await client.exists(pinKey)).toBe(0);
        await client.del(purpose === 'pin_change' ? accountBudgetKey : budgetKey);
        await otp.sendOtp(phone, purpose);
        await client.pExpire(pinKey, 0);
        expect(await otp.verifyOtp(phone, lastCode(), purpose)).toEqual({
          valid: false,
          status: 'INVALID',
        });
      },
    );

    it('binds financial codes to the exact operation and consumes once across replicas', async () => {
      const binding = 'a'.repeat(64);
      const financeKey = key.replace('phone_verification', 'admin_finance');
      await otp.sendOtp(phone, 'admin_finance', binding);
      const code = lastCode();
      expect(code).toMatch(/^\d{6}$/);
      const stored = (await redis.get<MobishastraChallenge>(financeKey))!;
      expect(stored.context).toBe(binding);
      expect(Object.keys(stored).sort()).toEqual(['attemptsRemaining', 'codeHash', 'context', 'provider', 'purpose', 'requestId', 'state']);
      expect(await otp.verifyOtp(phone, code, 'admin_finance', 'b'.repeat(64))).toMatchObject({ valid: false });
      expect(await otp.verifyOtp(phone, code, 'pin_change')).toMatchObject({ valid: false });
      const results = await Promise.all(Array.from({ length: 20 }, () =>
        local.verify(phone, code, financeKey, stored, 'admin_finance', binding)));
      expect(results.filter(result => result.valid)).toHaveLength(1);
      expect(await client.exists(financeKey)).toBe(0);
      expect(await otp.verifyOtp(phone, code, 'admin_finance', binding)).toMatchObject({ valid: false });
      expect(keccel.verifyOtp).not.toHaveBeenCalled();
    });

    it('expires financial codes, limits attempts and forbids unbound provider fallback', async () => {
      const binding = 'a'.repeat(64);
      const financeKey = key.replace('phone_verification', 'admin_finance');
      await otp.sendOtp(phone, 'admin_finance', binding);
      await client.pExpire(financeKey, 30000);
      for (let attempt = 0; attempt < 5; attempt++) {
        expect(await otp.verifyOtp(phone, '000000', 'admin_finance', binding)).toMatchObject({ valid: false });
        if (attempt < 4) expect(await client.pTTL(financeKey)).toBeLessThanOrEqual(30000);
      }
      expect(await client.exists(financeKey)).toBe(0);
      await client.del(protectedBudgetKey);
      await otp.sendOtp(phone, 'admin_finance', binding);
      await client.pExpire(financeKey, 0);
      expect(await otp.verifyOtp(phone, lastCode(), 'admin_finance', binding)).toMatchObject({ valid: false });
      await redis.set(financeKey, { provider: 'keccel', requestId: 'unbound' }, 30);
      expect(await otp.verifyOtp(phone, lastCode(), 'admin_finance', binding)).toMatchObject({ valid: false });
      expect(keccel.verifyOtp).not.toHaveBeenCalled();
    });

    it('keeps historical Mobishastra phone challenges valid without allowing PIN recovery', async () => {
      await otp.sendOtp(phone);
      const legacy = await snapshot();
      delete legacy.purpose;
      await client.set(key, JSON.stringify(legacy), { KEEPTTL: true });
      expect(
        await local.verify(phone, lastCode(), key, legacy, 'pin_reset'),
      ).toEqual({ valid: false, status: 'INVALID' });
      expect(await otp.verifyOtp(phone, lastCode())).toMatchObject({
        valid: true,
      });
    });

    it('keeps the pending reset window for fifteen minutes but issues a five-minute reset token', async () => {
      const user = {
        id: 'pin-reset-user',
        phone: `+${phone}`,
        role: UserRole.PASSENGER,
        status: UserStatus.ACTIVE,
        isActive: true,
      };
      const auth = Object.create(AuthService.prototype) as AuthService;
      Object.assign(auth, {
        userRepository: {
          findOne: jest.fn().mockResolvedValue(user),
          update: jest.fn().mockResolvedValue({ affected: 1 }),
        },
        otpService: otp,
        redisService: redis,
        logger: { log: jest.fn() },
      });
      await auth.requestPinResetOtp({ phone: user.phone });
      const pendingKey = `auth:pin-reset-otp:${user.id}`;
      const proofKey = `auth:pin-reset:${user.id}`;
      try {
        expect(await client.ttl(pendingKey)).toBeGreaterThan(890);
        const result = await auth.verifyPinResetOtp({
          phone: user.phone,
          otp: lastCode(),
        });
        expect(result.expiresInSeconds).toBe(300);
        expect(await client.exists(pendingKey)).toBe(0);
        await expect(
          auth.verifyPinResetOtp({ phone: user.phone, otp: lastCode() }),
        ).rejects.toMatchObject({ status: 400 });
      } finally {
        await client.del([pendingKey, proofKey]);
      }
    });

    it('deletes the challenge after exactly five wrong attempts without extending its TTL', async () => {
      await otp.sendOtp(`+${phone}`);
      await client.pExpire(key, 30000);
      for (let attempt = 1; attempt <= 5; attempt++) {
        expect(await otp.verifyOtp(`+${phone}`, '00000')).toMatchObject({
          valid: false,
        });
        if (attempt < 5) {
          expect((await snapshot()).attemptsRemaining).toBe(5 - attempt);
          expect(await client.pTTL(key)).toBeLessThanOrEqual(30000);
        }
      }
      expect(await client.exists(key)).toBe(0);
      expect(await otp.verifyOtp(`+${phone}`, lastCode())).toMatchObject({
        valid: false,
      });
    });

    it('rejects expired codes and expired verification proofs', async () => {
      await otp.sendOtp(`+${phone}`);
      await client.pExpire(key, 0);
      expect(await otp.verifyOtp(`+${phone}`, lastCode())).toMatchObject({
        valid: false,
      });
      await client.del(budgetKey);
      await otp.sendOtp(`+${phone}`);
      const result = await otp.verifyOtp(`+${phone}`, lastCode());
      await client.pExpire(key, 0);
      expect(
        await otp.consumePhoneVerificationProof(
          `+${phone}`,
          result.verificationToken!,
        ),
      ).toBe(false);
    });

    it('denies an immediate resend without destroying the first usable code', async () => {
      await otp.sendOtp(`+${phone}`);
      const stored = await client.get(key);
      await expect(otp.sendOtp(`+${phone}`)).rejects.toMatchObject({
        status: 429,
      });
      expect(await client.get(key)).toBe(stored);
      expect(sms.sendCode).toHaveBeenCalledTimes(1);
      expect(await otp.verifyOtp(`+${phone}`, lastCode())).toMatchObject({
        valid: true,
      });
    });

    it('invalidates the old proof on resend and ignores stale verifier snapshots', async () => {
      await otp.sendOtp(`+${phone}`);
      const old = await snapshot();
      const code = lastCode();
      const proof = await otp.verifyOtp(`+${phone}`, code);
      await client.del(budgetKey);
      await otp.sendOtp(`+${phone}`);
      expect(await local.verify(phone, code, key, old)).toMatchObject({
        valid: false,
      });
      expect(
        await otp.consumePhoneVerificationProof(
          `+${phone}`,
          proof.verificationToken!,
        ),
      ).toBe(false);
      expect(await otp.verifyOtp(`+${phone}`, lastCode())).toMatchObject({
        valid: true,
      });
    });

    it('validates a challenge only once even when Lua is called concurrently by replicas', async () => {
      await otp.sendOtp(`+${phone}`);
      const stored = await snapshot();
      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          local.verify(phone, lastCode(), key, stored),
        ),
      );
      expect(results.filter((result) => result.valid)).toHaveLength(1);
      const proof = results.find((result) => result.valid)!.verificationToken!;
      const consumed = await Promise.all(
        Array.from({ length: 20 }, () => local.consumeProof(phone, proof, key)),
      );
      expect(consumed.filter(Boolean)).toHaveLength(1);
    });

    it('honors the five-attempt budget during concurrent brute force', async () => {
      await otp.sendOtp(`+${phone}`);
      const stored = await snapshot();
      await Promise.all(
        Array.from({ length: 20 }, () =>
          local.verify(phone, '00000', key, stored),
        ),
      );
      expect(await client.exists(key)).toBe(0);
      expect(await local.verify(phone, lastCode(), key, stored)).toMatchObject({
        valid: false,
      });
    });

    it('does not activate a pending challenge before the provider confirms the send', async () => {
      let release!: () => void;
      let started!: () => void;
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      sms.sendCode.mockImplementationOnce(async () => {
        started();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      });
      const sending = otp.sendOtp(`+${phone}`);
      await entered;
      try {
        const pending = await snapshot();
        expect(pending.state).toBe('pending');
        expect(
          await local.verify(phone, lastCode(), key, pending),
        ).toMatchObject({ valid: false });
        await expect(
          otp.verifyOtp(`+${phone}`, lastCode()),
        ).rejects.toMatchObject({ status: 409 });
        await expect(otp.sendOtp(`+${phone}`)).rejects.toMatchObject({
          status: 409,
        });
      } finally {
        release();
        await sending;
      }
      expect(await otp.verifyOtp(`+${phone}`, lastCode())).toMatchObject({
        valid: true,
      });
    });

    it('cleans up a rejected SMS and makes no fallback call', async () => {
      sms.sendCode.mockRejectedValueOnce(new Error('no credits'));
      await expect(otp.sendOtp(`+${phone}`)).rejects.toMatchObject({
        status: 503,
      });
      expect(await client.exists(key)).toBe(0);
      expect(await otp.verifyOtp(`+${phone}`, lastCode())).toMatchObject({
        valid: false,
      });
      expect(keccel.sendOtp).not.toHaveBeenCalled();
    });
  },
);
