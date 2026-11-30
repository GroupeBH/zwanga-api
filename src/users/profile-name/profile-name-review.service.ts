import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { bullJobsEnabled } from '../../background-jobs/jobs.config';
import {
  enqueueTransactionalNotifications,
  TransactionalNotification,
} from '../../notifications/transactional-notification';
import {
  profileNameFingerprint,
  profileNameIssue,
} from './profile-name.policy';

export const PROFILE_NAME_REVIEW_TYPE = 'profile_name_review';
export const PROFILE_NAME_REVIEW_BATCH = 100;
const DAY = 86400000;
export interface ReviewCandidate {
  id: string;
  firstName: string;
  lastName: string;
  hasPushToken: boolean;
  approvedKyc: boolean;
  profileNameReminderFingerprint: string | null;
  profileNameReminderAt: Date | null;
  profileNameReminderCount: number;
}

@Injectable()
export class ProfileNameReviewService {
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  // Legacy fallback; BullMQ owns scheduling after cutover. SQL guards both modes.
  @Cron('*/1 * * * *', { waitForCompletion: true })
  async scheduledTick(): Promise<void> {
    if (!bullJobsEnabled(this.config)) await this.tick();
  }

  async tick(now = new Date()): Promise<void> {
    // Always active after migration/deployment; no separate feature flag.
    // Kinshasa is UTC+1, no DST. Nonurgent reminders only between 09:00 and 18:00.
    const hour = (now.getUTCHours() + 1) % 24;
    if (hour < 9 || hour >= 18) return;
    await this.db.transaction(async (manager) => {
      await manager.query("SET LOCAL lock_timeout='1s'");
      await manager.query("SET LOCAL statement_timeout='5s'");
      const rows: ReviewCandidate[] = await manager.query(
        `SELECT u.id,u."firstName",u."lastName",
        (NULLIF(trim(u."fcmToken"),'') IS NOT NULL) AS "hasPushToken",
        EXISTS(SELECT 1 FROM kyc_documents k WHERE k."userId"=u.id AND k.status='approved') AS "approvedKyc",
        u."profileNameReminderFingerprint",u."profileNameReminderAt",u."profileNameReminderCount"
        FROM users u WHERE u."isActive"=true AND u."deletedAt" IS NULL
          AND u.status IN ('active','pending_kyc') AND u.role IN ('driver','passenger')
          AND u."profileNameNextCheckAt" <= $1
        ORDER BY u."profileNameNextCheckAt",u.id LIMIT $2 FOR NO KEY UPDATE OF u SKIP LOCKED`,
        [now, PROFILE_NAME_REVIEW_BATCH],
      );
      if (!rows.length) return;
      const notifications: TransactionalNotification[] = [];
      const updates = rows.map((user) => {
        const suspicious =
          !user.approvedKyc &&
          Boolean(
            profileNameIssue(user.firstName) || profileNameIssue(user.lastName),
          );
        const fingerprint = suspicious
          ? profileNameFingerprint(user.firstName, user.lastName)
          : null;
        const same =
          fingerprint !== null &&
          fingerprint === user.profileNameReminderFingerprint;
        let count = same ? user.profileNameReminderCount : 0;
        let sentAt = same ? user.profileNameReminderAt : null;
        if (
          suspicious &&
          user.hasPushToken &&
          count < 3 &&
          (!sentAt || now.getTime() - sentAt.getTime() >= 7 * DAY)
        ) {
          count++;
          sentAt = now;
          notifications.push({
            eventKey: `profile-name-review:v1:${user.id}:${fingerprint}:${count}`,
            userId: user.id,
            title: 'Vérifiez votre nom de profil',
            body: 'Votre prénom ou votre nom semble incomplet ou saisi par erreur. Ouvrez Profil → Modifier le profil pour le corriger. S’il est exact, contactez le support.',
            isAutomatic: true,
            data: {
              type: PROFILE_NAME_REVIEW_TYPE,
              fingerprint,
              expiresAt: new Date(now.getTime() + DAY).toISOString(),
            },
          });
        }
        return { id: user.id, fingerprint, count, sentAt };
      });
      await enqueueTransactionalNotifications(manager, notifications);
      await manager.query(
        `UPDATE users u SET "profileNameNextCheckAt"=$2,
        "profileNameReminderFingerprint"=v.fingerprint,"profileNameReminderCount"=v.count,"profileNameReminderAt"=v."sentAt"
        FROM jsonb_to_recordset($1::jsonb) AS v(id uuid,fingerprint text,count smallint,"sentAt" timestamptz)
        WHERE u.id=v.id`,
        [JSON.stringify(updates), new Date(now.getTime() + DAY)],
      );
    });
  }
}
