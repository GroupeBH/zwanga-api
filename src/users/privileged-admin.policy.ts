import { ForbiddenException } from '@nestjs/common';
import { User, UserRole, UserStatus } from './entities/user.entity';

type Actor = Pick<
  User,
  'role' | 'status' | 'isActive' | 'passwordChangeRequired'
>;

/** Recheck database identity; a stale JWT role is not financial authority. */
export function assertActiveSuperAdmin(actor: Actor | null | undefined): void {
  if (
    !actor ||
    actor.role !== UserRole.SUPER_ADMIN ||
    actor.status !== UserStatus.ACTIVE ||
    !actor.isActive ||
    actor.passwordChangeRequired !== false
  ) {
    throw new ForbiddenException(
      'Opération réservée au super administrateur actif.',
    );
  }
}
