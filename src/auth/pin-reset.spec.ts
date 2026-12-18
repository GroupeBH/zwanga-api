import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { validate } from 'class-validator';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import {
  LoginDto,
  PinResetConfirmDto,
  PinResetRequestDto,
  PinResetVerifyOtpDto,
} from './dto/auth.dto';
import { ChangePinDto } from '../users/dto/user.dto';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { RedisService } from '../common/services/redis.service';
import { KeccelOtpService } from '../keccel-otp/keccel-otp.service';
import { OTP_SMS_MESSAGES } from '../keccel-otp/otp-messages';
import { OtpService } from '../otp/otp.service';
import { loginAttemptKeys } from './login-attempt';
import { loginAccountLimitKey } from './login-account-limits';

describe('PIN reset security', () => {
  const userId = '123e4567-e89b-42d3-a456-426614174000';
  let user: User;
  let userRepository: {
    findOne: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  let otpService: {
    validitySeconds: jest.Mock;
    sendOtp: jest.Mock;
    verifyOtp: jest.Mock;
  };
  let redisService: {
    getClient: jest.Mock;
    get: jest.Mock;
    set: jest.Mock;
    consumeIfValueMatches: jest.Mock;
  };
  let service: AuthService;
  let transactionManager: {
    findOne: jest.Mock;
    update: jest.Mock;
    query: jest.Mock;
  };
  let failCommit: boolean;
  let values: Map<string, string>;
  let resetProtection: jest.Mock;

  afterEach(() => jest.restoreAllMocks());

  beforeEach(() => {
    user = {
      id: userId,
      phone: '+243831919710',
      role: UserRole.PASSENGER,
      status: UserStatus.ACTIVE,
      isActive: true,
      isPhoneVerified: false,
      password: 'previous-hash',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      lastPinResetTokenHash: null,
      googleId: 'old-google-identity',
      appleId: 'old-apple-identity',
    } as User;
    failCommit = false;
    values = new Map([[`auth:pin-reset-otp:${userId}`, 'pending']]);
    transactionManager = {
      query: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(async () => ({ ...user })),
      update: jest.fn(async (_entity, _id, patch) =>
        Object.assign(user, patch),
      ),
    };
    userRepository = {
      findOne: jest.fn().mockResolvedValue(user),
      save: jest.fn().mockImplementation((value) => Promise.resolve(value)),
      update: jest.fn(async (_id, patch) => {
        Object.assign(user, patch);
        return { affected: 1 };
      }),
      manager: {
        transaction: jest.fn(async (work) => {
          const previous = { ...user };
          try {
            const result = await work(transactionManager);
            if (failCommit) throw new Error('commit failed');
            return result;
          } catch (error) {
            Object.assign(user, previous);
            throw error;
          }
        }),
      },
    };
    otpService = {
      validitySeconds: jest.fn().mockReturnValue(300),
      sendOtp: jest.fn().mockResolvedValue({ success: true }),
      verifyOtp: jest.fn().mockResolvedValue({ valid: true }),
    };
    resetProtection = jest.fn().mockResolvedValue(0);
    redisService = {
      getClient: jest.fn(() => ({ eval: resetProtection })),
      get: jest.fn(async (key) => values.get(key) ?? null),
      set: jest.fn(async (key, value) => {
        values.set(key, value);
      }),
      consumeIfValueMatches: jest.fn(async (key, expected) => {
        if (values.get(key) !== expected) return false;
        values.delete(key);
        return true;
      }),
    };
    service = new AuthService(
      userRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      otpService as any,
      redisService as any,
    );
  });

  it('rejects newPin on login and requires the current PIN', async () => {
    const dto = Object.assign(new LoginDto(), {
      phone: user.phone,
      newPin: '5678',
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['newPin', 'pin']),
    );
  });

  it('requires the old PIN on the authenticated change route', async () => {
    const dto = Object.assign(new ChangePinDto(), { newPin: '5678' });

    const errors = await validate(dto);

    expect(errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ property: 'oldPin' })]),
    );
  });

  it('defensively refuses a PIN change without the old PIN', async () => {
    const usersService = new UsersService(
      userRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      usersService.changePin(userId, { newPin: '5678' } as ChangePinDto),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('does not reveal whether an account exists when requesting an OTP', async () => {
    userRepository.findOne.mockResolvedValue(null);

    const result = await service.requestPinResetOtp(
      Object.assign(new PinResetRequestDto(), { phone: '+243000000000' }),
    );

    expect(result.message).toContain('Si ce compte');
    expect(otpService.sendOtp).not.toHaveBeenCalled();
  });

  it('requests a PIN reset OTP with a five-minute pending window', async () => {
    await service.requestPinResetOtp(
      Object.assign(new PinResetRequestDto(), { phone: user.phone }),
    );

    expect(otpService.sendOtp).toHaveBeenCalledWith(user.phone, 'pin_reset');
    expect(redisService.set).toHaveBeenCalledWith(
      `auth:pin-reset-otp:${userId}`,
      'pending',
      300,
    );
  });

  it('resolves a local spelling but sends to the canonical destination of the selected account', async () => {
    user.phone = '0831919710';
    await service.requestPinResetOtp({ phone: ' +243 831919710 ' });
    expect(userRepository.findOne).toHaveBeenCalledWith({ where: {
      phone: expect.objectContaining({ type: 'raw', objectLiteralParameters: { accountPhone: '+243831919710' } }),
    } });
    expect(otpService.sendOtp).toHaveBeenCalledWith('+243831919710', 'pin_reset');
  });

  it('does not authenticate another owner if phone ownership changes between identity and PIN checks', async () => {
    jest.spyOn(service, 'validateUser').mockResolvedValue({ ...user, id: 'different-owner' });
    await expect(service.login({ phone: user.phone, pin: '1234' })).rejects.toMatchObject({ status: 401 });
    expect(userRepository.update).not.toHaveBeenCalled();
  });

  it('aligns the pending window with Mobishastra without exposing provider metadata or the OTP', async () => {
    otpService.validitySeconds.mockReturnValue(900);
    otpService.sendOtp.mockResolvedValue({ success: true, codeLength: 6, expiresInSeconds: 895, otp: '123456' });
    const sent = await service.requestPinResetOtp({ phone: user.phone });
    expect(redisService.set).toHaveBeenCalledWith(`auth:pin-reset-otp:${userId}`, 'pending', 895);
    userRepository.findOne.mockResolvedValueOnce(null);
    expect(await service.requestPinResetOtp({ phone: user.phone })).toEqual(sent);
    expect(Object.keys(sent)).toEqual(['message', 'expiresInSeconds']);
    expect(sent.expiresInSeconds).toBe(900);
    expect(JSON.stringify(sent)).not.toContain('123456');
  });

  it('completes forgotten-PIN recovery through the real Keccel adapter without invoking Didit', async () => {
    // Only HTTP and storage are simulated; AuthService, OtpService and Keccel's
    // request/response handling run together. No real SMS or database writes.
    const config = new ConfigService({
      OTP_PROVIDER: 'didit',
      OTP_PIN_RESET_PROVIDER: 'keccel',
      KECCEL_TOKEN: 'test-token',
      KECCEL_FROM: 'Zwanga',
    });
    const http = {
      post: jest.fn(() => of({ data: { status: 'SENT' } })),
      request: jest
        .fn()
        .mockReturnValueOnce(
          of({ data: { success: 'true', statusOTP: 'INVALID' } }),
        )
        .mockReturnValue(of({ data: { success: 'true', statusOTP: 'VALID' } })),
    };
    const router = new OtpService(
      config,
      {
        get: async (key: string) => JSON.parse(values.get(key) ?? 'null'),
        set: async (key: string, value: unknown) => {
          values.set(key, JSON.stringify(value));
        },
        del: async (key: string) => {
          values.delete(key);
        },
        getClient: () => ({
          eval: async () => 0, // Send budgets are covered by otp-send-budget.spec.ts.
          set: async (key: string, value: string) => {
            if (values.has(key)) return null;
            values.set(key, value);
            return 'OK';
          },
        }),
        consumeIfValueMatches: async (key: string, value: unknown) => {
          if (values.get(key) !== JSON.stringify(value)) return false;
          values.delete(key);
          return true;
        },
      } as unknown as RedisService,
      new KeccelOtpService(http as unknown as HttpService, config),
    );
    otpService.sendOtp.mockImplementation(router.sendOtp.bind(router));
    otpService.verifyOtp.mockImplementation(router.verifyOtp.bind(router));
    values.clear();

    await service.requestPinResetOtp({ phone: user.phone });
    expect(http.post).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        to: '243831919710',
        message: OTP_SMS_MESSAGES.pinReset,
        length: 6,
        lifetime: 300,
      }),
      expect.any(Object),
    );
    await expect(
      service.verifyPinResetOtp({ phone: user.phone, otp: '000000' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(values.has(`auth:pin-reset:${userId}`)).toBe(false);

    const { resetToken } = await service.verifyPinResetOtp({
      phone: user.phone,
      otp: '123456',
    });
    expect(http.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ to: '243831919710', otp: '123456' }),
      }),
    );
    await service.resetPin({ resetToken, newPin: '5678' });
    expect(await bcrypt.compare('5678', user.password)).toBe(true);
    expect(user.accessToken).toBeNull();
    expect(user.googleId).toBeNull();
    expect(user.appleId).toBeNull();
    expect(user.refreshToken).toBeNull();
    await expect(
      service.verifyPinResetOtp({ phone: user.phone, otp: '123456' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(http.request).toHaveBeenCalledTimes(2);
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledWith(
      'https://api.keccel.com/otp/generate',
      expect.any(Object),
      expect.any(Object),
    );
    expect(http.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: 'https://api.keccel.com/otp/validate' }),
    );
  });

  it('stores only a hash of the five-minute reset token', async () => {
    const result = await service.verifyPinResetOtp(
      Object.assign(new PinResetVerifyOtpDto(), {
        phone: user.phone,
        otp: '123456',
      }),
    );

    expect(result.expiresInSeconds).toBe(300);
    expect(result.resetToken).toMatch(
      new RegExp(`^${userId}\\.[A-Za-z0-9_-]{43}$`),
    );
    expect(redisService.consumeIfValueMatches).toHaveBeenCalledWith(
      `auth:pin-reset-otp:${userId}`,
      'pending',
    );
    expect(redisService.set).toHaveBeenCalledWith(
      `auth:pin-reset:${userId}`,
      expect.stringMatching(/^[a-f0-9]{64}$/),
      300,
    );
    expect(user.isPhoneVerified).toBe(true);
    expect(userRepository.update).toHaveBeenCalledWith({
      id: user.id, phone: user.phone, role: user.role,
      status: user.status, isActive: true,
    }, { isPhoneVerified: true });
  });

  it('does not persist phone verification or issue reset proof for an invalid SMS code', async () => {
    otpService.verifyOtp.mockResolvedValue({ valid: false });
    await expect(service.verifyPinResetOtp({ phone: user.phone, otp: '000000' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(user.isPhoneVerified).toBe(false);
    expect(userRepository.update).not.toHaveBeenCalled();
    expect(redisService.set).not.toHaveBeenCalled();
  });

  it('does not issue reset proof when the account changed during SMS verification', async () => {
    userRepository.update.mockResolvedValueOnce({ affected: 0 });
    await expect(service.verifyPinResetOtp({ phone: user.phone, otp: '123456' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(user.isPhoneVerified).toBe(false);
    expect(redisService.set).not.toHaveBeenCalled();
  });

  it('does not announce successful verification when persistence fails', async () => {
    userRepository.update.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(service.verifyPinResetOtp({ phone: user.phone, otp: '123456' }))
      .rejects.toThrow('database unavailable');
    expect(redisService.set).not.toHaveBeenCalled();
  });

  it('does not accept an OTP outside a pending PIN reset request', async () => {
    redisService.get.mockResolvedValueOnce(null);

    await expect(
      service.verifyPinResetOtp(
        Object.assign(new PinResetVerifyOtpDto(), {
          phone: user.phone,
          otp: '123456',
        }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(otpService.verifyOtp).not.toHaveBeenCalled();
    expect(redisService.set).not.toHaveBeenCalled();
  });

  it('consumes the token once, changes the PIN, and revokes sessions', async () => {
    const { resetToken } = await service.verifyPinResetOtp(
      Object.assign(new PinResetVerifyOtpDto(), {
        phone: user.phone,
        otp: '123456',
      }),
    );

    const dto = Object.assign(new PinResetConfirmDto(), {
      resetToken,
      newPin: '5678',
    });
    await service.resetPin(dto);

    expect(redisService.consumeIfValueMatches).toHaveBeenCalledWith(
      `auth:pin-reset:${userId}`,
      expect.stringMatching(/^[a-f0-9]{64}$/),
    );
    expect(await bcrypt.compare('5678', user.password)).toBe(true);
    expect(user.refreshToken).toBeNull();
    expect(user.accessToken).toBeNull();
    expect(transactionManager.update).toHaveBeenCalledWith(User, user.id, {
      password: user.password,
      accessToken: null,
      refreshToken: null,
      googleId: null,
      appleId: null,
      lastPinResetTokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(transactionManager.findOne).toHaveBeenCalledWith(
      User,
      expect.objectContaining({
        lock: { mode: 'for_no_key_update' },
      }),
    );

    redisService.consumeIfValueMatches.mockResolvedValueOnce(false);
    await expect(service.resetPin(dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  async function issueProof() {
    const { resetToken } = await service.verifyPinResetOtp(
      Object.assign(new PinResetVerifyOtpDto(), {
        phone: user.phone,
        otp: '123456',
      }),
    );
    return Object.assign(new PinResetConfirmDto(), {
      resetToken,
      newPin: '5678',
    });
  }

  it('clears only this canonical account login protection after a verified recovery', async () => {
    const dto = await issueProof();
    user.phone = '0831919710';
    await service.resetPin(dto);
    expect(resetProtection.mock.calls.map(call => call[1].keys)).toEqual([
      loginAttemptKeys(user.phone),
      [`throttle:v2:${loginAccountLimitKey(user.phone)}`],
      [`throttle:v2:${loginAccountLimitKey(user.phone, 86400000)}`],
    ]);
    expect(transactionManager.update.mock.invocationCallOrder[0])
      .toBeLessThan(resetProtection.mock.invocationCallOrder[0]);
    resetProtection.mockClear();
    await expect(service.resetPin(dto)).rejects.toBeInstanceOf(BadRequestException);
    expect(resetProtection).not.toHaveBeenCalled();
  });

  it('keeps the proof and rolls back the PIN if resetting login protection fails', async () => {
    const dto = await issueProof();
    resetProtection.mockRejectedValueOnce(new Error('internal Redis address withheld'));
    await expect(service.resetPin(dto)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(user.password).toBe('previous-hash');
    expect(user.lastPinResetTokenHash).toBeNull();
    expect(user.googleId).toBe('old-google-identity');
    expect(values.has(`auth:pin-reset:${userId}`)).toBe(true);
    await expect(service.resetPin(dto)).resolves.toHaveProperty('message');
  });

  it('bounds a stalled unlock under the row lock and allows retry', async () => {
    const dto = await issueProof();
    resetProtection.mockImplementationOnce(() => new Promise(() => undefined));
    await expect(service.resetPin(dto)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(user.password).toBe('previous-hash');
    expect(user.lastPinResetTokenHash).toBeNull();
    expect(values.has(`auth:pin-reset:${userId}`)).toBe(true);
    await expect(service.resetPin(dto)).resolves.toHaveProperty('message');
  });

  it('keeps the proof and old PIN after a database write failure, allowing a retry', async () => {
    const dto = await issueProof();
    const proof = values.get(`auth:pin-reset:${userId}`);
    transactionManager.update.mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    await expect(service.resetPin(dto)).rejects.toThrow('database unavailable');
    expect(user.password).toBe('previous-hash');
    expect(user.lastPinResetTokenHash).toBeNull();
    expect(user.googleId).toBe('old-google-identity');
    expect(user.appleId).toBe('old-apple-identity');
    expect(values.get(`auth:pin-reset:${userId}`)).toBe(proof);
    await expect(service.resetPin(dto)).resolves.toHaveProperty('message');
    expect(await bcrypt.compare('5678', user.password)).toBe(true);
  });

  it('does not consume a proof when a deferred trigger fails at COMMIT', async () => {
    const dto = await issueProof();
    failCommit = true;
    await expect(service.resetPin(dto)).rejects.toThrow('commit failed');
    expect(user.password).toBe('previous-hash');
    expect(values.has(`auth:pin-reset:${userId}`)).toBe(true);
    expect(user.googleId).toBe('old-google-identity');
    expect(user.appleId).toBe('old-apple-identity');
    failCommit = false;
    await expect(service.resetPin(dto)).resolves.toHaveProperty('message');
  });

  it('returns success and prevents replay even if Redis cleanup fails', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const dto = await issueProof();
    redisService.consumeIfValueMatches.mockRejectedValueOnce(
      new Error('redis down'),
    );
    await expect(service.resetPin(dto)).resolves.toHaveProperty('message');
    expect(values.has(`auth:pin-reset:${userId}`)).toBe(true);
    await expect(service.resetPin(dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(transactionManager.update).toHaveBeenCalledTimes(1);
  });

  it('does not delete a newer proof during cleanup', async () => {
    const dto = await issueProof();
    transactionManager.update.mockImplementationOnce(
      async (_entity, _id, patch) => {
        Object.assign(user, patch);
        values.set(`auth:pin-reset:${userId}`, 'newer-proof');
      },
    );
    await service.resetPin(dto);
    expect(values.get(`auth:pin-reset:${userId}`)).toBe('newer-proof');
  });

  it('bounds a stalled Redis read while holding a user lock and keeps the proof', async () => {
    const dto = await issueProof();
    redisService.get
      .mockResolvedValueOnce(values.get(`auth:pin-reset:${userId}`))
      .mockImplementationOnce(() => new Promise(() => undefined));
    await expect(service.resetPin(dto)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(transactionManager.update).not.toHaveBeenCalled();
    expect(user.lastPinResetTokenHash).toBeNull();
    expect(values.has(`auth:pin-reset:${userId}`)).toBe(true);
  });

  it.each([null, 'replacement-proof'])(
    'rechecks expiry/replacement under the row lock (%s)',
    async (proof) => {
      const dto = await issueProof();
      redisService.get
        .mockResolvedValueOnce(values.get(`auth:pin-reset:${userId}`))
        .mockResolvedValueOnce(proof);
      await expect(service.resetPin(dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(transactionManager.update).not.toHaveBeenCalled();
      expect(resetProtection).not.toHaveBeenCalled();
    },
  );

  it.each([
    { isActive: false },
    { status: UserStatus.SUSPENDED },
    { status: UserStatus.INACTIVE },
    { role: UserRole.ADMIN },
    { role: UserRole.SUPER_ADMIN },
  ])(
    'rechecks account eligibility after OTP verification (%j)',
    async (patch) => {
      const dto = await issueProof();
      Object.assign(user, patch);
      await expect(service.resetPin(dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(transactionManager.update).not.toHaveBeenCalled();
      expect(resetProtection).not.toHaveBeenCalled();
    },
  );
});
