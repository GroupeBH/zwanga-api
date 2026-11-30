import type { EntityManager } from 'typeorm';
import type { Notification } from '../../notifications/entities/notification.entity';
import {
  profileNameFingerprint,
  profileNameIssue,
} from './profile-name.policy';

/** Check again immediately before sending/retrying, never trust a queued profile snapshot. */
export async function isProfileNameReviewDeliverable(
  manager: Pick<EntityManager, 'query'>,
  notification: Pick<Notification, 'userId' | 'data'>,
  now = new Date(),
): Promise<boolean> {
  const data = notification.data;
  if (
    !notification.userId ||
    typeof data?.fingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(data.fingerprint)
  )
    return false;
  const expiresAt = Date.parse(data?.expiresAt);
  const hour = (now.getUTCHours() + 1) % 24;
  if (
    !Number.isFinite(expiresAt) ||
    expiresAt <= now.getTime() ||
    hour < 9 ||
    hour >= 18
  )
    return false;
  const [user] = await manager.query(
    `SELECT u."firstName",u."lastName" FROM users u
    WHERE u.id=$1 AND u."isActive"=true AND u."deletedAt" IS NULL
      AND u.status IN ('active','pending_kyc') AND u.role IN ('driver','passenger')
      AND NOT EXISTS(SELECT 1 FROM kyc_documents k WHERE k."userId"=u.id AND k.status='approved')`,
    [notification.userId],
  );
  return Boolean(
    user &&
    (profileNameIssue(user.firstName) || profileNameIssue(user.lastName)) &&
    profileNameFingerprint(user.firstName, user.lastName) === data.fingerprint,
  );
}
