import { BadRequestException } from '@nestjs/common';
import { EntityManager, Repository } from 'typeorm';
import { User, UserStatus } from './entities/user.entity';
import { accountPhoneWhere, canonicalAccountPhone } from './phone-identity';
import { assertPhoneNotDeleted, blockedRegistrationPhone } from './deleted-phone.policy';
import { assertProfileNames } from './profile-name/profile-name.policy';

/** Pending KYC is still a usable account, not an available phone number. */
export function accountReservesPhone(
  user: Pick<User, 'isActive' | 'status'> | null | undefined,
): boolean {
  return Boolean(
    user &&
    user.isActive !== false &&
    user.status !== UserStatus.INACTIVE &&
    user.status !== UserStatus.SUSPENDED,
  );
}

/**
 * Registration never evicts an existing owner, including disabled accounts.
 * Only an explicitly voluntary deletion releases its phone, atomically in PostgreSQL.
 * The new account receives a new UUID and inherits no history or verification.
 */
export async function saveRegistrationWithPhone(
  users: Repository<User>,
  newUser: User,
  afterSave?: (user: User, manager: EntityManager) => Promise<void>,
): Promise<User> {
  assertProfileNames(newUser.firstName, newUser.lastName);
  return users.manager.transaction(async (manager) => {
    const phone = canonicalAccountPhone(newUser.phone);
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`zwanga:registration-phone:${phone}`],
    );
    await assertPhoneNotDeleted(manager, phone);
    const repository = manager.getRepository(User);
    const previous = await repository.findOne({
      where: { phone: accountPhoneWhere(phone, false) },
      lock: { mode: 'pessimistic_write' },
    });
    if (accountReservesPhone(previous)) {
      throw new BadRequestException({
        code: 'PHONE_ALREADY_REGISTERED',
        message: 'Ce numéro de téléphone est déjà utilisé',
      });
    }
    if (previous) {
      throw blockedRegistrationPhone();
    }
    newUser.phone = phone;
    const saved = await repository.save(newUser);
    // Phone ownership and all mandatory signup records commit or roll back together.
    await afterSave?.(saved, manager);
    return saved;
  });
}
