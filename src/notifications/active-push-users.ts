import { IsNull, MoreThan, Not, Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';

export const AUTOMATIC_NOTIFICATION_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
type Audience = 'daily' | 'recommendations';

// Skip expensive lookups for ineligible users. The enqueue transaction still
// rechecks the cooldown under the per-user lock.
export async function eligiblePushUsers(
  db: Pick<Repository<User>, 'query'>, ids: string[], audience: Audience,
): Promise<Set<string>> {
  const rows: { id: string }[] = await db.query(
    `SELECT u.id FROM unnest($1::uuid[]) AS u(id)
     WHERE NOT EXISTS (
       SELECT 1 FROM notifications n WHERE n."userId"::text = u.id::text
         AND n."isAutomatic" AND n.status IN ('pending','sent','failed')
         AND n."createdAt" > $2
     ) ${audience === 'recommendations' ? `AND EXISTS (
       SELECT 1 FROM bookings b WHERE b."passengerId"=u.id AND b.status IN ('accepted','completed')
     )` : ''}`,
    [ids, new Date(Date.now() - AUTOMATIC_NOTIFICATION_COOLDOWN_MS)],
  );
  return new Set(rows.map(row => row.id));
}

/** Keyset batches keep cron memory bounded without changing legacy API responses. */
export async function* activePushUsers(
  users: Repository<User>,
  audience?: Audience,
): AsyncGenerator<User> {
  let cursor: string | undefined;
  for (;;) {
    const batch = await users.find({
      where: {
        isActive: true,
        fcmToken: Not(IsNull()),
        ...(cursor ? { id: MoreThan(cursor) } : {}),
      },
      select: ['id', 'firstName', 'role', 'fcmToken'],
      order: { id: 'ASC' },
      take: 100,
    });
    const reachable = batch.filter(user => user.fcmToken?.trim());
    const eligible = audience && reachable.length
      ? await eligiblePushUsers(users, reachable.map(user => user.id), audience)
      : null;
    for (const user of reachable) if (!eligible || eligible.has(user.id)) yield user;
    if (batch.length < 100) return;
    cursor = batch[batch.length - 1].id;
  }
}
