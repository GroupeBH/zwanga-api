import { AuthService } from './auth.service';
import { authenticatedSessionWhere } from './authenticated-session';
import { GoogleStrategy } from './strategies/google.strategy';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';

jest.mock('bcrypt', () => ({
  compare: jest.fn(async (value, hash) => hash === `hash:${value}`),
  hash: jest.fn(async value => `hash:${value}`),
}));

function fixture() {
  const state = {
    id: 'account', phone: '+243900000000', password: 'hash:1234',
    email: 'account@example.invalid', googleId: 'verified-google', appleId: 'verified-apple',
    isActive: true, role: UserRole.PASSENGER, status: UserStatus.ACTIVE,
    accessToken: 'previous-access', refreshToken: 'previous-refresh',
  } as User;
  const users = {
    findOne: jest.fn(async ({ where }) => {
      if (where.googleId && where.googleId !== state.googleId) return null;
      if (where.appleId && where.appleId !== state.appleId) return null;
      return { ...state };
    }),
    update: jest.fn(async (where, changes) => {
      if (typeof where !== 'string' && Object.entries(where).some(([key, value]) => state[key] !== value)) {
        return { affected: 0 };
      }
      Object.assign(state, changes);
      return { affected: 1 };
    }),
    create: jest.fn(), save: jest.fn(),
  };
  let sequence = 0;
  const jwt = { signAsync: jest.fn(async () => `unit-session-${++sequence}`) };
  const service = new AuthService(users as any, {} as any, jwt as any,
    { get: jest.fn() } as any, {} as any, {} as any, {} as any, {} as any,
    { getClient: () => ({ eval: jest.fn().mockResolvedValue(0) }) } as any);
  const login = (provider: string) => {
    if (provider === 'pin') return service.login({ phone: state.phone, pin: '1234' });
    if (provider === 'admin') return service.adminLogin({ phone: state.phone, password: '1234' });
    if (provider === 'google') return service.validateGoogleUser({
      googleId: 'verified-google', email: state.email, emailVerified: true,
      firstName: 'Test', lastName: 'Compte', profilePicture: null,
    });
    return service.validateAppleUser({ appleId: 'verified-apple', email: state.email, emailVerified: true });
  };
  return { service, state, users, jwt, login };
}

describe('session issuance cannot undo account recovery', () => {
  for (const provider of ['pin', 'admin', 'google', 'apple']) {
    it(`${provider}: preserves a valid login and writes the credential condition atomically`, async () => {
      const f = fixture();
      if (provider === 'admin') f.state.role = UserRole.ADMIN;
      await expect(f.login(provider)).resolves.toHaveProperty('accessToken');
      expect(f.users.update).toHaveBeenCalledTimes(1);
      const credential = provider === 'google' ? { googleId: 'verified-google' }
        : provider === 'apple' ? { appleId: 'verified-apple' } : { password: 'hash:1234' };
      expect(f.users.update).toHaveBeenCalledWith(expect.objectContaining({
        id: f.state.id, role: f.state.role, isActive: true, phone: f.state.phone,
        status: UserStatus.ACTIVE, ...credential,
      }), expect.objectContaining({ lastLoginAt: expect.any(Date) }));
    });

    it.each(['reset', 'suspension', 'role', 'phone', 'deactivation'])(
      `${provider}: refuses a stale connection after concurrent %s`, async change => {
        const f = fixture();
        if (provider === 'admin') f.state.role = UserRole.ADMIN;
        f.jwt.signAsync.mockImplementationOnce(async () => {
          if (change === 'reset') Object.assign(f.state, { password: 'new-hash', googleId: null, appleId: null });
          if (change === 'suspension') f.state.status = UserStatus.SUSPENDED;
          if (change === 'role') f.state.role = UserRole.MARKETER;
          if (change === 'phone') f.state.phone = '+243900000001';
          if (change === 'deactivation') f.state.isActive = false;
          f.state.accessToken = null;
          f.state.refreshToken = null;
          return 'not-delivered';
        });
        await expect(f.login(provider)).rejects.toMatchObject({
          status: 401, response: { code: 'AUTHENTICATION_CHANGED' },
        });
        expect(f.state.accessToken).toBeNull();
        expect(f.state.refreshToken).toBeNull();
      },
    );
  }

  it('never drops a null phone condition in a legacy account', () => {
    const f = fixture(); Object.assign(f.state, { phone: null });
    expect(authenticatedSessionWhere(f.state, { googleId: 'verified-google' }).phone)
      .toMatchObject({ type: 'isNull' });
  });
  it('fails closed if the verified credential is missing', () => {
    expect(() => authenticatedSessionWhere(fixture().state, { password: undefined as any }))
      .toThrow('compte a changé');
  });
});

describe.each(['google', 'apple'])('%s identity ownership', provider => {
  it.each([true, false, undefined])('does not reattach by email after PIN recovery (verified=%s)', async emailVerified => {
    const f = fixture();
    f.state.googleId = null;
    f.state.appleId = null;
    const login = provider === 'google' ? f.service.validateGoogleUser({
      googleId: 'verified-google', email: f.state.email, emailVerified,
      firstName: 'Test', lastName: 'Compte', profilePicture: null,
    }) : f.service.validateAppleUser({
      appleId: 'verified-apple', email: f.state.email, emailVerified: emailVerified as boolean,
    });
    await expect(login).rejects.toMatchObject({ response: { code: 'OAUTH_ACCOUNT_LINK_REQUIRED' } });
    expect(f.users.update).not.toHaveBeenCalled();
    expect(f.users.save).not.toHaveBeenCalled();
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it.each([false, undefined])('never registers an unverified provider email (%s)', async emailVerified => {
    const f = fixture();
    f.users.findOne.mockResolvedValue(null as any);
    const login = provider === 'google' ? f.service.validateGoogleUser({
      googleId: 'new-google', email: f.state.email, emailVerified,
      firstName: 'Test', lastName: 'Compte', profilePicture: null,
    }, f.state.phone) : f.service.validateAppleUser({
      appleId: 'new-apple', email: f.state.email, emailVerified: emailVerified as boolean,
    }, f.state.phone);
    await expect(login).rejects.toThrow('email');
    expect(f.users.create).not.toHaveBeenCalled();
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
});

describe('Google verified email evidence is preserved', () => {
  it.each([undefined, null, '', '   '])('never performs an undefined/empty email lookup (%s)', async email => {
    const f = fixture(); f.users.findOne.mockResolvedValue(null as any);
    await expect(f.service.validateGoogleUser({ googleId: 'new-google', email,
      firstName: '', lastName: '', profilePicture: null } as any)).rejects.toThrow('email');
    expect(f.users.findOne).toHaveBeenCalledTimes(1);
    expect(f.users.findOne).toHaveBeenCalledWith({ where: { googleId: 'new-google' } });
    expect(f.users.create).not.toHaveBeenCalled(); expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it.each([undefined, null, '', '   '])('never queries an empty provider subject (%s)', async googleId => {
    const f = fixture();
    await expect(f.service.validateGoogleUser({ googleId, email: f.state.email,
      firstName: '', lastName: '', profilePicture: null } as any)).rejects.toThrow('Identité Google');
    expect(f.users.findOne).not.toHaveBeenCalled(); expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it('preserves an existing subject-only Google login without querying an email', async () => {
    const f = fixture();
    await expect(f.service.validateGoogleUser({ googleId: 'verified-google',
      firstName: '', lastName: '', profilePicture: null } as any)).resolves.toHaveProperty('accessToken');
    expect(f.users.findOne).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])('mobile forwards the verified provider claim (%s)', async emailVerified => {
    const f = fixture();
    const validateGoogleUser = jest.fn().mockResolvedValue({});
    Object.assign(f.service, {
      verifyGoogleIdToken: jest.fn().mockResolvedValue({
        googleId: 'verified-google', email: f.state.email, emailVerified,
      }), validateGoogleUser,
    });
    await f.service.googleMobileLogin('fake-test-token');
    expect(validateGoogleUser).toHaveBeenCalledWith(expect.objectContaining({ emailVerified }),
      undefined, undefined, undefined);
  });
  it.each([true, false, undefined, 'true'])('web trusts only the provider boolean (%s)', async verified => {
    const done = jest.fn();
    await GoogleStrategy.prototype.validate.call({}, 'not-returned', 'not-returned', {
      id: 'verified-google', name: { givenName: 'Test', familyName: 'Compte' },
      emails: [{ value: 'account@example.invalid', verified }], photos: [],
    }, done);
    expect(done).toHaveBeenCalledWith(null, expect.objectContaining({ emailVerified: verified === true }));
  });
});
