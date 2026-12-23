import { PhoneVerificationContext } from './dto/user.dto';
import { UserRole, UserStatus } from './entities/user.entity';
import { In, Not } from 'typeorm';
import { UsersService } from './users.service';

describe('UsersService OTP routes', () => {
  it('explains a deleted number without sending or charging an unnecessary registration SMS', async () => {
    const sendOtp = jest.fn();
    const service = {
      userRepository: { manager: { query: jest.fn().mockResolvedValue([{ deleted: true }]) }, findOne: jest.fn() },
      otpService: { validitySeconds: () => 899, sendOtp },
    };
    await expect(UsersService.prototype.sendPhoneVerificationOtp.call(service, {
      phone: '0890000001', context: PhoneVerificationContext.REGISTRATION,
    })).rejects.toMatchObject({ status: 409, response: { code: 'PHONE_PREVIOUSLY_DELETED', message: expect.stringContaining('compte supprimé') } });
    expect(sendOtp).not.toHaveBeenCalled();
    expect(service.userRepository.findOne).not.toHaveBeenCalled();
  });
  it.each([UserStatus.ACTIVE, UserStatus.PENDING_KYC])(
    'verifies an existing %s account after an app update without changing login or creating a new account',
    async (status) => {
      const phone = '+243000000000';
      const update = jest.fn().mockResolvedValue({ affected: 1 });
      const sendOtp = jest.fn().mockResolvedValue({ success: true, codeLength: 5, expiresInSeconds: 899 });
      const verifyOtp = jest.fn().mockResolvedValue({ valid: false });
      const service = {
        userRepository: {
          findOne: jest.fn().mockResolvedValue({ id: 'fixture-existing', isActive: true, status, isPhoneVerified: false }),
          update,
        },
        otpService: { validitySeconds: () => 899, sendOtp, verifyOtp },
      };
      await expect(UsersService.prototype.sendPhoneVerificationOtp.call(service, {
        phone, context: PhoneVerificationContext.UPDATE,
      })).resolves.toMatchObject({ codeLength: 5 });
      expect(sendOtp).toHaveBeenCalledWith(phone, 'phone_verification');
      expect(update).not.toHaveBeenCalled();
      await expect(UsersService.prototype.verifyPhoneOtp.call(service, { phone, otp: '12345' }))
        .rejects.toThrow('invalide');
      expect(update).not.toHaveBeenCalled();
      verifyOtp.mockResolvedValue({ valid: true });
      await expect(UsersService.prototype.verifyPhoneOtp.call(service, { phone, otp: '12345' }))
        .resolves.toMatchObject({ valid: true });
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith({ phone: expect.objectContaining({ type: 'raw', objectLiteralParameters: { accountPhone: phone } }), isPhoneVerified: false, isActive: true,
        status: Not(In([UserStatus.INACTIVE, UserStatus.SUSPENDED])),
      }, { isPhoneVerified: true });
    },
  );

  it('never forwards provider codes, raw responses or OTPs to the mobile', async () => {
    const service = {
      userRepository: {
        manager: { query: jest.fn().mockResolvedValue([]) },
        findOne: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      },
      otpService: { validitySeconds: () => 899,
        sendOtp: jest.fn().mockResolvedValue({
          success: true,
          codeLength: 5,
          expiresInSeconds: 899,
          otp: '12345',
          code: '12345',
          message: 'provider echoed 12345',
          raw: { msgtext: '12345' },
        }),
        verifyOtp: jest.fn().mockResolvedValue({
          valid: true,
          otp: '12345',
          code: '12345',
          verificationToken: 'x'.repeat(43),
          expiresInSeconds: 850,
        }),
      },
    };
    const sent = (await UsersService.prototype.sendPhoneVerificationOtp.call(
      service,
      {
        phone: '+243900000000',
        context: PhoneVerificationContext.REGISTRATION,
      },
    )) as Record<string, unknown>;
    const verified = (await UsersService.prototype.verifyPhoneOtp.call(
      service,
      {
        phone: '+243900000000',
        otp: '12345',
      },
    )) as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual([
      'codeLength',
      'expiresInSeconds',
      'message',
    ]);
    expect(Object.keys(verified).sort()).toEqual([
      'expiresInSeconds',
      'message',
      'valid',
      'verificationToken',
    ]);
    expect(JSON.stringify({ sent, verified })).not.toContain('12345');
  });

  it('passes Mobishastra expiry and length through the existing send endpoint', async () => {
    const service = {
      userRepository: { findOne: jest.fn().mockResolvedValue(null), manager: { query: jest.fn().mockResolvedValue([]) } },
      otpService: { validitySeconds: () => 899,
        sendOtp: jest.fn().mockResolvedValue({
          success: true,
          codeLength: 5,
          expiresInSeconds: 899,
        }),
      },
    };
    expect(
      await UsersService.prototype.sendPhoneVerificationOtp.call(service, {
        phone: '+243900000000',
        context: PhoneVerificationContext.REGISTRATION,
      }),
    ).toMatchObject({
      codeLength: 5,
      expiresInSeconds: 899,
      message: expect.any(String) as unknown,
    });
  });

  it('returns the registration proof even when no account exists yet', async () => {
    const verificationToken = 'x'.repeat(43);
    const service = {
      userRepository: { update: jest.fn().mockResolvedValue({ affected: 0 }) },
      otpService: {
        verifyOtp: jest.fn().mockResolvedValue({
          valid: true,
          verificationToken,
          expiresInSeconds: 850,
        }),
      },
    };
    expect(
      await UsersService.prototype.verifyPhoneOtp.call(service, {
        phone: '+243900000000',
        otp: '12345',
      }),
    ).toMatchObject({ valid: true, verificationToken, expiresInSeconds: 850 });
  });
  it.each([
    PhoneVerificationContext.REGISTRATION,
    PhoneVerificationContext.LOGIN,
    PhoneVerificationContext.UPDATE,
  ])(
    'sends through the OTP service for %s and preserves the app response',
    async (context) => {
      const sendOtp = jest.fn().mockResolvedValue({ success: true });
      const service = {
        logger: { log: jest.fn(), warn: jest.fn() },
        userRepository: {
          manager: { query: jest.fn().mockResolvedValue([]) },
          findOne: jest
            .fn()
            .mockResolvedValue(
              context === PhoneVerificationContext.REGISTRATION
                ? null
                : { id: 'user-1' },
            ),
        },
        otpService: { validitySeconds: () => 899, sendOtp },
      } as unknown as UsersService;

      const result: unknown =
        await UsersService.prototype.sendPhoneVerificationOtp.call(service, {
          phone: '+243891234567',
          context,
        });

      expect(sendOtp).toHaveBeenCalledWith(
        '+243891234567',
        'phone_verification',
      );
      expect(result).toEqual({
        message: expect.stringContaining('Si ce numéro'),
        codeLength: 5,
        expiresInSeconds: 899,
      });
    },
  );

  it('keeps a new account pending until a phone OTP is verified', async () => {
    const verifyOtp = jest.fn().mockResolvedValue({ valid: true });
    const update = jest.fn().mockResolvedValue({ affected: 1 });
    const service = {
      logger: { log: jest.fn(), warn: jest.fn() },
      otpService: { verifyOtp },
      userRepository: { update },
    } as unknown as UsersService;

    await expect(
      UsersService.prototype.verifyPhoneOtp.call(service, {
        phone: '+243891234567',
        otp: '12345',
      }),
    ).resolves.toMatchObject({ valid: true });
    expect(verifyOtp).toHaveBeenCalledWith(
      '+243891234567',
      '12345',
      'phone_verification',
    );
    expect(update).toHaveBeenCalledWith(
      {
        phone: expect.objectContaining({ type: 'raw', objectLiteralParameters: { accountPhone: '+243891234567' } }),
        isPhoneVerified: false,
        isActive: true,
        status: Not(In([UserStatus.INACTIVE, UserStatus.SUSPENDED])),
      },
      { isPhoneVerified: true },
    );
  });

  it('does not clear the pending flag for an invalid OTP', async () => {
    const update = jest.fn();
    const service = {
      logger: { log: jest.fn(), warn: jest.fn() },
      otpService: { verifyOtp: jest.fn().mockResolvedValue({ valid: false }) },
      userRepository: { update },
    } as unknown as UsersService;

    await expect(
      UsersService.prototype.verifyPhoneOtp.call(service, {
        phone: '+243891234567',
        otp: '00000',
      }),
    ).rejects.toThrow('Code OTP invalide ou expiré');
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    { status: UserStatus.INACTIVE, isActive: false },
    { status: UserStatus.SUSPENDED, isActive: false },
    { status: UserStatus.SUSPENDED, isActive: true },
    { status: UserStatus.ACTIVE, isActive: false },
  ])(
    'blocks registration OTP for an unavailable account (%j) without changing it',
    async (account) => {
      const sendOtp = jest.fn().mockResolvedValue({ success: true });
      const update = jest.fn();
      const service = {
        logger: { log: jest.fn(), warn: jest.fn() },
        userRepository: {
          manager: { query: jest.fn().mockResolvedValue([]) },
          findOne: jest.fn().mockResolvedValue({ id: 'old-user', ...account }),
          update,
        },
        otpService: { validitySeconds: () => 899, sendOtp },
      } as unknown as UsersService;
      await expect(
        UsersService.prototype.sendPhoneVerificationOtp.call(service, {
          phone: ' +243891234567 ',
          context: PhoneVerificationContext.REGISTRATION,
        }),
      ).rejects.toMatchObject({
        response: { code: 'PHONE_REGISTRATION_BLOCKED' },
      });
      expect(sendOtp).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    },
  );

  it.each([UserStatus.ACTIVE, UserStatus.PENDING_KYC])(
    'keeps the phone reserved for an enabled %s account',
    async (status) => {
      const sendOtp = jest.fn();
      const service = {
        logger: { log: jest.fn(), warn: jest.fn() },
        userRepository: {
          manager: { query: jest.fn().mockResolvedValue([]) },
          findOne: jest
            .fn()
            .mockResolvedValue({ id: 'active-user', isActive: true, status }),
        },
        otpService: { validitySeconds: () => 899, sendOtp },
      } as unknown as UsersService;
      await expect(
        UsersService.prototype.sendPhoneVerificationOtp.call(service, {
          phone: '+243891234567',
          context: PhoneVerificationContext.REGISTRATION,
        }),
      ).resolves.toMatchObject({ codeLength: 5, expiresInSeconds: 899, message: expect.stringContaining('Si ce numéro') });
      expect(sendOtp).not.toHaveBeenCalled();
    },
  );

  it.each([PhoneVerificationContext.LOGIN, PhoneVerificationContext.UPDATE])(
    'does not send a %s OTP to a disabled old account',
    async (context) => {
      const sendOtp = jest.fn();
      const service = {
        logger: { log: jest.fn(), warn: jest.fn() },
        userRepository: {
          findOne: jest.fn().mockResolvedValue({
            isActive: false,
            status: UserStatus.SUSPENDED,
          }),
        },
        otpService: { validitySeconds: () => 899, sendOtp },
      } as unknown as UsersService;
      await expect(
        UsersService.prototype.sendPhoneVerificationOtp.call(service, {
          phone: '+243891234567',
          context,
        }),
      ).resolves.toMatchObject({ codeLength: 5, expiresInSeconds: 899, message: expect.stringContaining('Si ce numéro') });
      expect(sendOtp).not.toHaveBeenCalled();
    },
  );

  it('keeps verification optional in the private profile without fabricating proof', async () => {
    const user = {
      id: 'user-1',
      phone: '+243891234567',
      isPhoneVerified: false,
      vehicles: [],
    };
    const service = {
      findOne: jest.fn().mockResolvedValue(user),
      enrichUserWithPresignedUrls: jest.fn().mockResolvedValue(user),
      toSafeUser: jest.fn().mockReturnValue(user),
      tripRepository: { count: jest.fn().mockResolvedValue(0) },
      bookingRepository: {
        count: jest.fn().mockResolvedValue(0),
        createQueryBuilder: jest.fn().mockReturnValue({
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getCount: jest.fn().mockResolvedValue(0),
        }),
      },
      messageRepository: { count: jest.fn().mockResolvedValue(0) },
      subscriptionsService: {
        getPremiumOverview: jest.fn().mockResolvedValue({
          isPremium: false,
          premiumBadgeEnabled: false,
        }),
      },
    } as unknown as UsersService;

    const result: unknown = await UsersService.prototype.getProfileSummary.call(
      service,
      user.id,
    );
    expect(result).toMatchObject({
      user: { isPhoneVerified: false, phoneVerificationRequired: false },
    });
  });

  it('refuses a phone replacement from a profile session and never writes a stale identity', async () => {
    const user = {
      id: 'user-1',
      phone: '+243891234567',
      firstName: 'Test',
      lastName: 'User',
      role: UserRole.PASSENGER,
      gender: null,
      profilePicture: null,
      kycDocuments: [],
      isPhoneVerified: true,
    };
    const update = jest
      .fn<Promise<{ affected: number }>, [string, Record<string, unknown>]>()
      .mockResolvedValue({ affected: 1 });
    const service = {
      logger: { log: jest.fn(), warn: jest.fn() },
      findOne: jest.fn().mockResolvedValue(user),
      userRepository: {
        findOne: jest.fn().mockResolvedValue(null),
        update,
      },
      enrichUserWithPresignedUrls: jest.fn().mockResolvedValue(user),
    } as unknown as UsersService;

    await expect(UsersService.prototype.updateProfile.call(service, user.id, {
      phone: '+243899999999',
    })).rejects.toMatchObject({ response: { code: 'PHONE_CHANGE_REQUIRES_SUPPORT' } });
    expect(update).not.toHaveBeenCalled();
    expect(user.phone).toBe('+243891234567');
    expect(user.isPhoneVerified).toBe(true);

    update.mockClear();
    await UsersService.prototype.updateProfile.call(service, user.id, {
      phone: '0891234567',
    });
    const unchangedPhoneUpdate: unknown = update.mock.calls[0][1];
    expect(unchangedPhoneUpdate).not.toHaveProperty('isPhoneVerified');
    expect(unchangedPhoneUpdate).not.toHaveProperty('phone');
  });
});
