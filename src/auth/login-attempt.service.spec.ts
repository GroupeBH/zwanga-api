import { Logger } from '@nestjs/common';
import { AuthService } from './auth.service';
import { UserRole, UserStatus } from '../users/entities/user.entity';
import * as bcrypt from 'bcrypt';

jest.mock('bcrypt', () => ({ compare: jest.fn(async (value, hash) => hash === `hash:${value}`) }));

function fixture(admin: boolean) {
  const user = { id: 'account', phone: '+243900000000', password: 'hash:1234',
    isActive: true, role: admin ? UserRole.ADMIN : UserRole.PASSENGER, status: UserStatus.ACTIVE };
  const users = { findOne: jest.fn(async () => ({ ...user })), update: jest.fn().mockResolvedValue({ affected: 1 }) };
  const jwt = { signAsync: jest.fn().mockResolvedValue('unit-token') };
  const evalScript = jest.fn().mockResolvedValue(0);
  const redis = { getClient: () => ({ eval: evalScript }), set: jest.fn() };
  const otp = { sendOtp: jest.fn().mockResolvedValue({ success: true }), validitySeconds: () => 900 };
  const service = new AuthService(users as any, {} as any, jwt as any, { get: jest.fn() } as any,
    {} as any, {} as any, {} as any, otp as any, redis as any);
  const run = (pin = '1234') => admin ? service.adminLogin({ phone: user.phone, password: pin })
    : service.login({ phone: user.phone, pin });
  return { service, user, users, jwt, redis, otp, evalScript, run };
}

describe('both password login entrypoints enforce shared progressive protection', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());
  for (const admin of [false, true]) {
    describe(admin ? 'admin' : 'mobile', () => {
      it.each(['unknown', 'no-password', 'suspended', 'inactive', 'disabled', 'wrong-password'])(
        'does the same credential work and returns the same rejection for %s', async kind => {
          jest.mocked(bcrypt.compare).mockClear();
          const f = fixture(admin);
          if (kind === 'unknown') f.users.findOne.mockResolvedValue(null as any);
          if (kind === 'no-password') f.user.password = null as any;
          if (kind === 'suspended') f.user.status = UserStatus.SUSPENDED;
          if (kind === 'inactive') f.user.status = UserStatus.INACTIVE;
          if (kind === 'disabled') f.user.isActive = false;
          const error = await f.run('5678').catch(value => value);
          expect(error.getStatus()).toBe(401);
          expect(error.getResponse()).toEqual({ statusCode: 401, error: 'Unauthorized',
            message: admin ? 'Numéro de téléphone ou mot de passe invalide' : 'Numéro de téléphone ou code PIN invalide' });
          expect(f.users.findOne).toHaveBeenCalledTimes(2);
          expect(bcrypt.compare).toHaveBeenCalledTimes(1);
          expect(f.jwt.signAsync).not.toHaveBeenCalled();
          expect(f.users.update).not.toHaveBeenCalled();
          expect(f.evalScript.mock.calls[1][1].arguments[1]).toBe('failure');
        },
      );
      it('never creates a session for a suspended account even with the correct credential', async () => {
        const f = fixture(admin); f.user.status = UserStatus.SUSPENDED;
        await expect(f.run()).rejects.toMatchObject({ status: 401 });
        expect(f.jwt.signAsync).not.toHaveBeenCalled();
      });
      it('does not read SQL or sign/store a session while blocked', async () => {
        const f = fixture(admin); f.evalScript.mockResolvedValue(30000);
        await expect(f.run()).rejects.toMatchObject({ status: 429 });
        expect(f.users.findOne).not.toHaveBeenCalled(); expect(f.jwt.signAsync).not.toHaveBeenCalled();
        expect(f.users.update).not.toHaveBeenCalled();
      });
      it('does not issue a session on an expired verification lease', async () => {
        const f = fixture(admin); f.evalScript.mockResolvedValueOnce(0).mockResolvedValueOnce(-1);
        await expect(f.run()).rejects.toMatchObject({ status: 503 });
        expect(f.jwt.signAsync).not.toHaveBeenCalled(); expect(f.users.update).not.toHaveBeenCalled();
      });
      it('records a wrong credential without issuing a session', async () => {
        const f = fixture(admin);
        await expect(f.run('5678')).rejects.toMatchObject({ status: 401 });
        expect(f.evalScript.mock.calls[1][1].arguments[1]).toBe('failure');
        expect(f.jwt.signAsync).not.toHaveBeenCalled();
      });
      it('counts unknown accounts by the same policy', async () => {
        const f = fixture(admin); f.users.findOne.mockResolvedValue(null as any);
        await expect(f.run()).rejects.toMatchObject({ status: 401 });
        expect(f.evalScript.mock.calls[1][1].arguments[1]).toBe('failure');
      });
      it('keeps the verified credential CAS when signing a successful session', async () => {
        const f = fixture(admin);
        await expect(f.run()).resolves.toHaveProperty('accessToken');
        expect(f.users.update).toHaveBeenCalledWith(expect.objectContaining({ password: 'hash:1234',
          phone: f.user.phone, role: f.user.role, isActive: true }), expect.any(Object));
        expect(f.evalScript.mock.invocationCallOrder[1]).toBeLessThan(f.jwt.signAsync.mock.invocationCallOrder[0]);
      });
    });
  }
  it('does not disclose the role of a non-admin account, even with a valid PIN', async () => {
    const f = fixture(true); f.user.role = UserRole.PASSENGER;
    await expect(f.run()).rejects.toThrow('Numéro de téléphone ou mot de passe invalide');
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it('shares the exact Redis keys between mobile and admin logins', async () => {
    const mobile = fixture(false), admin = fixture(true);
    await mobile.run(); await admin.run();
    expect(mobile.evalScript.mock.calls[0][1].keys).toEqual(admin.evalScript.mock.calls[0][1].keys);
  });
  it('keeps forgotten PIN recovery outside the login failure/lease keys', async () => {
    const f = fixture(false); f.evalScript.mockResolvedValue(900000);
    await expect(f.run()).rejects.toMatchObject({ status: 429 });
    await expect(f.service.requestPinResetOtp({ phone: f.user.phone })).resolves.toHaveProperty('message');
    expect(f.otp.sendOtp).toHaveBeenCalledWith(f.user.phone, 'pin_reset');
    expect(f.evalScript).toHaveBeenCalledTimes(1);
  });
});
