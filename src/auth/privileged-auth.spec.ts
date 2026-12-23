import { AuthService } from './auth.service';
import { UserRole, UserStatus } from '../users/entities/user.entity';
import * as bcrypt from 'bcrypt';

jest.mock('bcrypt', () => ({
  compare: jest.fn(async (plain, hash) => hash === `hash:${plain}`),
  hash: jest.fn(async (plain) => `hash:${plain}`),
}));

function fixture() {
  const user = {
    id: 'actor',
    phone: '+243900000000' as string | null,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    isActive: true,
    passwordChangeRequired: true,
    password: 'hash:old-password',
  };
  const users = {
    findOne: jest.fn().mockResolvedValue(user),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const tokens = jest
    .fn()
    .mockResolvedValue({
      accessToken: 'test-access',
      refreshToken: 'test-refresh',
    });
  const evaluate = jest.fn().mockResolvedValue(0);
  const service = Object.assign(Object.create(AuthService.prototype), {
    userRepository: users,
    generateTokens: tokens,
    redisService: { getClient: () => ({ eval: evaluate }) },
  }) as AuthService;
  return { service, users, user, tokens, evaluate };
}

describe('privileged password and OAuth boundaries', () => {
  beforeEach(() => jest.clearAllMocks());
  it('changes the password and revokes both sessions in one conditional write', async () => {
    const f = fixture();
    await f.service.changeAdminPassword('actor', {
      currentPassword: 'old-password',
      newPassword: 'new-password',
    });
    expect(f.users.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'actor',
        password: 'hash:old-password',
        role: UserRole.SUPER_ADMIN,
      }),
      {
        password: 'hash:new-password',
        passwordChangeRequired: false,
        accessToken: null,
        refreshToken: null,
      },
    );
    expect(f.tokens).not.toHaveBeenCalled();
  });
  it('does not overwrite a concurrent reset or demotion', async () => {
    const f = fixture();
    f.users.update.mockResolvedValue({ affected: 0 });
    await expect(
      f.service.changeAdminPassword('actor', {
        currentPassword: 'old-password',
        newPassword: 'new-password',
      }),
    ).rejects.toThrow('Reconnectez');
    expect(f.users.update).toHaveBeenCalledTimes(1);
  });
  it('does not revoke sessions when the old password is invalid', async () => {
    const f = fixture();
    await expect(
      f.service.changeAdminPassword('actor', {
        currentPassword: 'wrong',
        newPassword: 'new-password',
      }),
    ).rejects.toThrow('actuel');
    expect(f.users.update).not.toHaveBeenCalled();
    expect(bcrypt.hash).not.toHaveBeenCalled();
    expect(f.evaluate.mock.calls[1][1].arguments[1]).toBe('failure');
  });
  it.each([30000, 900000])('does not verify or hash a password during cooldown %d', async delay => {
    const f = fixture(); f.evaluate.mockResolvedValue(delay);
    await expect(f.service.changeAdminPassword('actor', {
      currentPassword: 'wrong', newPassword: 'new-password',
    })).rejects.toMatchObject({ status: 429 });
    expect(bcrypt.compare).not.toHaveBeenCalled(); expect(bcrypt.hash).not.toHaveBeenCalled();
    expect(f.users.update).not.toHaveBeenCalled();
  });
  it('does not write after an expired verification lease or Redis failure', async () => {
    const f = fixture(); f.evaluate.mockResolvedValueOnce(0).mockResolvedValueOnce(-1);
    await expect(f.service.changeAdminPassword('actor', {
      currentPassword: 'old-password', newPassword: 'new-password',
    })).rejects.toMatchObject({ status: 503 });
    expect(bcrypt.hash).not.toHaveBeenCalled(); expect(f.users.update).not.toHaveBeenCalled();
  });
  it('keeps protection for legacy admins without a phone and binds the null phone CAS', async () => {
    const f = fixture(); f.user.phone = null;
    await f.service.changeAdminPassword('actor', { currentPassword: 'old-password', newPassword: 'new-password' });
    expect(f.evaluate.mock.calls[0][1].keys[0]).toMatch(/^auth:admin-password:v1:/);
    expect(f.users.update.mock.calls[0][0].phone).toMatchObject({ type: 'isNull' });
  });
  for (const provider of ['google', 'apple']) {
    const login = (f: ReturnType<typeof fixture>) =>
      provider === 'google'
        ? f.service.validateGoogleUser({
            googleId: 'test-google',
            email: 'test@example.invalid',
            firstName: 'Test',
            lastName: 'User',
            profilePicture: null,
          })
        : f.service.validateAppleUser({
            appleId: 'test-apple',
            email: 'test@example.invalid',
            emailVerified: true,
          });
    for (const match of ['provider', 'email']) {
      it.each([UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETER, UserRole.MARKETING_MANAGER])(
        `${provider} refuses ${match} matched %s before linking or token issuance`,
        async (role) => {
          const f = fixture();
          f.user.role = role;
          if (match === 'email') f.users.findOne.mockResolvedValueOnce(null);
          await expect(login(f)).rejects.toThrow('back-office');
          expect(f.users.update).not.toHaveBeenCalled();
          expect(f.tokens).not.toHaveBeenCalled();
        },
      );
    }
    it.each([UserRole.DRIVER, UserRole.PASSENGER])(
      `${provider} keeps existing self-service %s login`,
      async (role) => {
        const f = fixture();
        f.user.role = role;
        await expect(login(f)).resolves.toHaveProperty('accessToken');
        expect(f.tokens).toHaveBeenCalledTimes(1);
      },
    );
  }
});
