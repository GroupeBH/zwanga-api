import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserRole, UserStatus } from '../users/entities/user.entity';
import { AdminService } from './admin.service';

describe('AdminService back-office account management', () => {
  const userRepository = {
    findOne: jest.fn(),
    save: jest.fn(),
  };
  let service: AdminService;

  const superAdmin = {
    id: 'super-1',
    role: UserRole.SUPER_ADMIN,
    isActive: true,
  };
  const adminAccount = {
    id: 'admin-1',
    role: UserRole.ADMIN,
    firstName: 'Alice',
    lastName: 'Admin',
    phone: '+243810000000',
    status: UserStatus.ACTIVE,
    isActive: true,
    isPhoneVerified: true,
    passwordChangeRequired: false,
    password: 'hashed',
    accessToken: 'token',
    refreshToken: 'refresh',
    fcmToken: 'fcm',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AdminService(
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
  });

  it('deactivates an operational admin and revokes sessions', async () => {
    userRepository.findOne
      .mockResolvedValueOnce(superAdmin)
      .mockResolvedValueOnce(adminAccount);
    userRepository.save.mockImplementation(async (user) => user);
    const deactivate = jest.fn().mockResolvedValue({ ...adminAccount, isActive: false,
      status: UserStatus.SUSPENDED, accessToken: null, refreshToken: null, fcmToken: null });
    Object.assign(service, { accountLifecycle: { deactivate } });

    const result = await service.deactivateAdminAccount('super-1', 'admin-1');

    expect(result.isActive).toBe(false);
    expect(result.status).toBe(UserStatus.SUSPENDED);
    expect(deactivate).toHaveBeenCalledWith('admin-1', UserStatus.SUSPENDED);
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('refuses to deactivate the connected super admin', async () => {
    userRepository.findOne.mockResolvedValue(superAdmin);

    await expect(
      service.deactivateAdminAccount('super-1', 'super-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('lets an admin create a marketer and refuses an administrator account', async () => {
    const admin = {
      id: 'admin-1',
      role: UserRole.ADMIN,
    };
    userRepository.findOne.mockResolvedValue(admin);
    (userRepository as { manager?: unknown }).manager = {
      transaction: async (work: (manager: {
        getRepository: () => {
          findOne: () => Promise<null>;
          create: (data: object) => object;
          save: (user: object) => Promise<object>;
        };
      }) => Promise<unknown>) =>
        work({
          getRepository: () => ({
            findOne: async () => null,
            create: (data) => data,
            save: async (user) => ({
              ...user,
              id: 'marketer-1',
              email: null,
              createdAt: new Date('2026-10-14T00:00:00.000Z'),
              updatedAt: new Date('2026-10-14T00:00:00.000Z'),
              lastLoginAt: null,
            }),
          }),
        }),
    };

    const created = await service.createAdminAccount('admin-1', {
      phone: '+243810000099',
      firstName: 'Mina',
      lastName: 'Market',
      defaultPassword: 'Temporaire-2026!',
      role: UserRole.MARKETER,
    });

    expect(created.role).toBe(UserRole.MARKETER);
    const manager = {
      phone: '+243810000097', firstName: 'Alice', lastName: 'Marketing',
      defaultPassword: 'Temporaire-2026!', role: UserRole.MARKETING_MANAGER as const,
    };
    await expect(service.createAdminAccount(admin.id, manager)).rejects.toBeInstanceOf(ForbiddenException);
    userRepository.findOne.mockResolvedValueOnce({
      ...superAdmin, status: UserStatus.ACTIVE, passwordChangeRequired: false,
    });
    await expect(service.createAdminAccount(superAdmin.id, manager)).resolves.toMatchObject({
      role: UserRole.MARKETING_MANAGER, passwordChangeRequired: true,
    });
    await expect(
      service.createAdminAccount('admin-1', {
        phone: '+243810000098',
        firstName: 'Nora',
        lastName: 'Admin',
        defaultPassword: 'Temporaire-2026!',
        role: UserRole.ADMIN,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses to alter another super admin from this list', async () => {
    userRepository.findOne
      .mockResolvedValueOnce(superAdmin)
      .mockResolvedValueOnce({ ...superAdmin, id: 'super-2' });

    await expect(
      service.resetAdminAccountPassword('super-1', 'super-2', 'Nouveau-2026!'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([UserRole.ADMIN, UserRole.SUPER_ADMIN])(
    'never promotes an existing customer from account creation (%s)', async role => {
      userRepository.findOne.mockResolvedValue({ id: 'actor', role });
      const victim = { ...adminAccount, id: 'customer', role: UserRole.DRIVER,
        status: UserStatus.SUSPENDED, googleId: 'test-google-id', appleId: 'test-apple-id' };
      const original = { ...victim };
      const save = jest.fn();
      (userRepository as { manager?: unknown }).manager = {
        transaction: (work: (manager: unknown) => Promise<unknown>) => work({
          getRepository: () => ({ findOne: jest.fn().mockResolvedValue(victim), save }),
        }),
      };
      await expect(service.createAdminAccount('actor', {
        phone: victim.phone, firstName: 'Test', lastName: 'Marketer',
        defaultPassword: 'Test-only-password', role: UserRole.MARKETER,
      })).rejects.toThrow('déjà ce numéro');
      expect(save).not.toHaveBeenCalled();
      expect(victim).toEqual(original);
    },
  );
});
