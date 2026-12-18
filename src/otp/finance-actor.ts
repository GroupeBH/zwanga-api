import { EntityManager } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { assertActiveSuperAdmin } from '../users/privileged-admin.policy';

export async function assertFinanceActor(
  manager: EntityManager,
  actorId: string,
): Promise<void> {
  if (!actorId) assertActiveSuperAdmin(null);
  assertActiveSuperAdmin(
    await manager.findOne(User, {
      where: { id: actorId },
      select: ['role', 'status', 'isActive', 'passwordChangeRequired'],
    }),
  );
}
