import { BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { UserRole, UserStatus } from '../users/entities/user.entity';

function fixture() {
  const users = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => ({
      isActive: true,
      ...value,
      id: 'new-account',
    })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    manager: { transaction: jest.fn(), query: jest.fn().mockResolvedValue([]) },
  };
  users.manager.transaction.mockImplementation((callback) =>
    callback({
      query: jest.fn().mockResolvedValue([]),
      getRepository: () => users,
    }),
  );
  const jwt = { signAsync: jest.fn(async () => 'test-token') };
  const vehicles = { create: jest.fn(), createForRegistration: jest.fn() };
  const otp = { consumePhoneVerificationProof: jest.fn().mockResolvedValue(true) };
  const config = { get: jest.fn() };
  const service = new AuthService(
    users as any,
    {} as any,
    jwt as any,
    config as any,
    {} as any,
    vehicles as any,
    { assertReferralAttribution: jest.fn(), registerUser: jest.fn(), registerUserInTransaction: jest.fn() } as any,
    otp as any,
    {} as any,
  );
  const signup = (
    provider: string,
    role: UserRole,
    isDriver: boolean,
    vehicle?: any,
    phoneVerificationToken?: string,
    details = { firstName: 'Test', lastName: 'Compte' },
  ) => {
    const options = { ...details, role, isDriver, vehicle, phoneVerificationToken };
    if (provider === 'phone')
      return service.register({
        ...options,
        phone: '+243900000000',
        pin: '1234',
      });
    if (provider === 'google')
      return service.validateGoogleUser(
        {
          ...details,
          googleId: 'google-test',
          email: 'test@example.invalid',
          profilePicture: null,
          emailVerified: true,
        },
        '+243900000000',
        null,
        options,
      );
    return service.validateAppleUser(
      {
        ...details,
        appleId: 'apple-test',
        email: 'test@example.invalid',
        emailVerified: true,
      },
      '+243900000000',
      options,
    );
  };
  return { users, jwt, vehicles, signup, otp, config };
}

describe.each(['phone', 'google', 'apple'])('%s registration phone proof', provider => {
  it('rejects keyboard names before saving or issuing a session', async () => {
    const f = fixture();
    await expect(f.signup(provider, UserRole.PASSENGER, false, undefined, undefined,
      { firstName: 'XZCXZCXZ', lastName: 'ZXCXZC' })).rejects.toMatchObject({
      status: 400, response: { code: 'PROFILE_NAME_INVALID', field: 'firstName' },
    });
    expect(f.users.save).not.toHaveBeenCalled();
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it('blocks administrative sanctions before consuming a proof or creating records', async () => {
    const f = fixture();
    f.users.manager.query.mockResolvedValue([{ deleted: false }]);
    await expect(f.signup(provider, UserRole.PASSENGER, false)).rejects.toMatchObject({
      status: 409, response: { code: 'PHONE_REGISTRATION_BLOCKED', message: expect.stringContaining('Contactez le support') },
    });
    expect(f.users.save).not.toHaveBeenCalled();
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
    expect(f.otp.consumePhoneVerificationProof).not.toHaveBeenCalled();
  });
  it('explains the permanent deleted-phone prohibition before issuing tokens or creating records', async () => {
    const f = fixture();
    f.users.manager.query.mockResolvedValue([{ deleted: true }]);
    await expect(f.signup(provider, UserRole.PASSENGER, false)).rejects.toMatchObject({
      status: 409, response: { code: 'PHONE_PREVIOUSLY_DELETED', message: expect.stringContaining('compte supprimé') },
    });
    expect(f.users.save).not.toHaveBeenCalled();
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
    expect(f.otp.consumePhoneVerificationProof).not.toHaveBeenCalled();
  });
  const token = 'x'.repeat(43);
  it('marks only an account backed by a consumed phone-bound proof as verified', async () => {
    const f = fixture();
    await f.signup(provider, UserRole.PASSENGER, false, undefined, token);
    expect(f.otp.consumePhoneVerificationProof).toHaveBeenCalledWith('+243900000000', token);
    expect(f.users.create).toHaveBeenCalledWith(expect.objectContaining({ isPhoneVerified: true }));
  });
  it('rejects invalid/expired/replayed proof before creating an account', async () => {
    const f = fixture();
    f.otp.consumePhoneVerificationProof.mockResolvedValue(false);
    await expect(f.signup(provider, UserRole.PASSENGER, false, undefined, token))
      .rejects.toMatchObject({ status: 400, response: { code: 'PHONE_VERIFICATION_INVALID' } });
    expect(f.users.save).not.toHaveBeenCalled();
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it('preserves old clients without fabricating phone verification', async () => {
    const f = fixture();
    await f.signup(provider, UserRole.PASSENGER, false);
    expect(f.otp.consumePhoneVerificationProof).not.toHaveBeenCalled();
    expect(f.users.create).toHaveBeenCalledWith(expect.objectContaining({ isPhoneVerified: false }));
  });
  it('can require proof later without changing the login contract', async () => {
    const f = fixture();
    f.config.get.mockImplementation(key => key === 'REGISTRATION_PHONE_OTP_REQUIRED' ? 'true' : undefined);
    await expect(f.signup(provider, UserRole.PASSENGER, false))
      .rejects.toMatchObject({ status: 400, response: { code: 'PHONE_VERIFICATION_REQUIRED' } });
    expect(f.users.save).not.toHaveBeenCalled();
  });
  it('requires a phone proof in production even with a missing registration switch', async () => {
    const f = fixture();
    f.config.get.mockImplementation(key => key === 'NODE_ENV' ? 'production' : undefined);
    await expect(f.signup(provider, UserRole.PASSENGER, false))
      .rejects.toMatchObject({ response: { code: 'PHONE_VERIFICATION_REQUIRED' } });
    expect(f.users.save).not.toHaveBeenCalled();
  });
  if (provider !== 'phone') {
    it('refuses implicit linking by email even with a verified provider identity', async () => {
      const f = fixture();
      f.config.get.mockImplementation(key => key === 'REGISTRATION_PHONE_OTP_REQUIRED' ? 'true' : undefined);
      f.users.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: 'existing', phone: '+243900000000', isPhoneVerified: false,
        isActive: true, status: UserStatus.ACTIVE, role: UserRole.PASSENGER,
      } as any);
      await expect(f.signup(provider, UserRole.PASSENGER, false)).rejects.toMatchObject({
        response: { code: 'OAUTH_ACCOUNT_LINK_REQUIRED' },
      });
      expect(f.users.create).not.toHaveBeenCalled();
      expect(f.otp.consumePhoneVerificationProof).not.toHaveBeenCalled();
      expect(f.users.update).not.toHaveBeenCalled();
      expect(f.jwt.signAsync).not.toHaveBeenCalled();
    });
  }
});

it.each([UserStatus.ACTIVE, UserStatus.PENDING_KYC])(
  'preserves the duplicate phone response and adds an actionable code (%s)',
  async (status) => {
    const f = fixture();
    f.users.findOne.mockResolvedValue({ id: 'existing', status, isActive: true } as any);
    await expect(f.signup('phone', UserRole.PASSENGER, false)).rejects.toMatchObject({
      status: 401,
      response: { code: 'PHONE_ALREADY_REGISTERED', message: 'Ce numéro de téléphone existe déjà' },
    });
    expect(f.users.save).not.toHaveBeenCalled();
    expect(f.users.update).not.toHaveBeenCalled();
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  },
);

for (const provider of ['phone', 'google', 'apple'])
  describe(`${provider} signup`, () => {
    it.each([
      { status: UserStatus.INACTIVE, isActive: false },
      { status: UserStatus.SUSPENDED, isActive: true },
      { status: UserStatus.ACTIVE, isActive: false },
    ])(
      'rejects a new account for an unavailable phone owner (%j)',
      async (state) => {
        const f = fixture();
        f.users.findOne.mockImplementation(async ({ where }) => {
          const conditions = Array.isArray(where) ? where : [where];
          return conditions.some(
            (condition) => condition.phone?.objectLiteralParameters?.accountPhone === '+243900000000',
          )
            ? {
                id: 'old-account',
                phone: '+243900000000',
                ...state,
                role: UserRole.DRIVER,
                isPhoneVerified: true,
              }
            : null;
        });
        await expect(f.signup(provider, UserRole.PASSENGER, false)).rejects.toMatchObject({
          response: { code: 'PHONE_REGISTRATION_BLOCKED' },
        });
        expect(f.users.update).not.toHaveBeenCalled();
        expect(f.users.save).not.toHaveBeenCalled();
        expect(f.jwt.signAsync).not.toHaveBeenCalled();
        expect(f.otp.consumePhoneVerificationProof).not.toHaveBeenCalled();
      },
    );

    it.each([UserStatus.ACTIVE, UserStatus.PENDING_KYC])(
      'rejects a phone reserved by an enabled %s owner',
      async (status) => {
        const f = fixture();
        f.users.findOne.mockImplementation(async ({ where }) => {
          const conditions = Array.isArray(where) ? where : [where];
          return conditions.some(
            (condition) => condition.phone?.objectLiteralParameters?.accountPhone === '+243900000000',
          )
            ? { id: 'existing-account', isActive: true, status }
            : null;
        });
        await expect(
          f.signup(provider, UserRole.PASSENGER, false),
        ).rejects.toThrow('déjà');
        expect(f.users.save).not.toHaveBeenCalled();
        expect(f.users.update).not.toHaveBeenCalled();
        expect(f.jwt.signAsync).not.toHaveBeenCalled();
      },
    );

    it('persists a passenger, no driver intent, and passenger tokens', async () => {
      const f = fixture();
      await f.signup(provider, UserRole.PASSENGER, false);
      expect(f.users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          role: UserRole.PASSENGER,
          isDriver: false,
          driverOnboardingRequestedAt: null,
        }),
      );
      expect(f.vehicles.create).not.toHaveBeenCalled();
      expect(f.jwt.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({ role: UserRole.PASSENGER }),
        expect.anything(),
      );
      for (const [, changes] of f.users.update.mock.calls as any[]) {
        expect(changes).not.toHaveProperty('role');
        expect(changes).not.toHaveProperty('isDriver');
      }
    });

    it('records driver intent and vehicle without granting driver permission', async () => {
      const f = fixture(),
        vehicle = { type: 'car', licensePlate: '1234AB56' };
      await f.signup(provider, UserRole.DRIVER, true, vehicle);
      expect(f.users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          role: UserRole.PASSENGER,
          isDriver: false,
          driverOnboardingRequestedAt: expect.any(Date),
        }),
      );
      expect(f.vehicles.createForRegistration).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'new-account' }), vehicle);
      expect(f.jwt.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({ role: UserRole.PASSENGER }),
        expect.anything(),
      );
    });

    it('does not issue tokens when vehicle creation aborts the signup transaction', async () => {
      const f = fixture();
      f.vehicles.createForRegistration.mockRejectedValue(new BadRequestException('duplicate plate'));
      await expect(f.signup(provider, UserRole.DRIVER, true, { type: 'car' })).rejects.toThrow('duplicate plate');
      expect(f.jwt.signAsync).not.toHaveBeenCalled();
      expect(f.users.manager.transaction).toHaveBeenCalledTimes(1);
    });

    it.each([true, false])(
      'rejects contradictory passenger/vehicle inputs before creating an account (flag=%s)',
      async (flag) => {
        const f = fixture();
        await expect(
          f.signup(
            provider,
            UserRole.PASSENGER,
            flag,
            flag ? undefined : { type: 'car' },
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(f.users.save).not.toHaveBeenCalled();
        expect(f.vehicles.create).not.toHaveBeenCalled();
      },
    );
  });
