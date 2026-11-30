import { AdminService } from './admin.service';
import { UserRole } from '../users/entities/user.entity';

describe('Admin deleted account activation', () => {
  it('does not claim to reactivate an anonymized account or release its number', async () => {
    const repository = {
      findOne: jest.fn().mockResolvedValue({ id: 'deleted', deletedAt: new Date(), role: UserRole.PASSENGER }),
      save: jest.fn(),
    };
    const service = Object.assign(Object.create(AdminService.prototype), {
      ensureAdmin: jest.fn().mockResolvedValue({ role: UserRole.ADMIN }),
      userRepository: repository, logger: { log: jest.fn() },
    });
    await expect(service.activateUser('deleted', 'admin')).rejects.toMatchObject({
      response: { code: 'DELETED_ACCOUNT_CANNOT_BE_REACTIVATED' },
    });
    expect(repository.save).not.toHaveBeenCalled();
  });
});
