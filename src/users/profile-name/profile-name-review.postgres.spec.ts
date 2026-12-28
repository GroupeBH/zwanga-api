import { ConfigService } from '@nestjs/config';
import { DataSource, EntitySchema } from 'typeorm';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { Notification } from '../../notifications/entities/notification.entity';
import { ProfileNameReview1780000151000 } from '../../database/migrations/1780000151000-ProfileNameReview';
import { JobsRuntime } from '../../background-jobs/jobs.runtime';
import { jobsSettings } from '../../background-jobs/jobs.config';
import { ProfileNameReviewService } from './profile-name-review.service';
import { ProfileNameReviewScheduler } from './profile-name-review.scheduler';
import { isProfileNameReviewDeliverable } from './profile-name-delivery';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
const DAY = 86400000;
const NOW = new Date('2026-11-30T10:00:00Z');
(bin ? describe : describe.skip)(
  'profile reviews on disposable PostgreSQL',
  () => {
    jest.setTimeout(90000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource, service: ProfileNameReviewService;
    const config = new ConfigService({
      BULLMQ_ENABLED: 'true',
    });
    beforeAll(async () => {
      db = await cluster.start();
      db.setOptions({
        entities: [
          new EntitySchema<any>({
            name: 'Notification',
            target: Notification,
            tableName: 'notifications',
            columns: {
              id: { type: 'uuid', primary: true, generated: 'uuid' },
              eventKey: { type: 'text', unique: true },
              userId: { type: 'uuid' },
              title: { type: 'text' },
              body: { type: 'text' },
              data: { type: 'jsonb' },
              fcmToken: { type: 'text' },
              isAutomatic: { type: 'boolean' },
              status: { type: 'text' },
              errorMessage: { type: 'text', nullable: true },
            },
          }),
        ],
      });
      await (db as any).buildMetadatas();
      await db.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
      await db.synchronize();
      await db.query(`CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "firstName" text,"lastName" text,"fcmToken" text,"isActive" boolean DEFAULT true,
      "deletedAt" timestamptz,status text DEFAULT 'active',role text DEFAULT 'passenger');
      CREATE TABLE kyc_documents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,status text);`);
      const runner = db.createQueryRunner();
      try {
        await new ProfileNameReview1780000151000().up(runner);
      } finally {
        await runner.release();
      }
      service = new ProfileNameReviewService(db);
    });
    afterAll(() => cluster.stop(), 40000);
    beforeEach(async () => {
      await db.query('TRUNCATE users, notifications, kyc_documents');
    });
    const user = async (
      firstName = 'XZCXZCXZ',
      lastName = 'ZXCXZC',
      token: string | null = 'synthetic-token',
    ) => {
      const [row] = await db.query(
        `INSERT INTO users("firstName","lastName","fcmToken","profileNameNextCheckAt")
      VALUES ($1,$2,$3,$4) RETURNING id`,
        [firstName, lastName, token, NOW],
      );
      return row.id;
    };
    const alerts = () => db.getRepository(Notification).find();
    const due = () =>
      db.query('UPDATE users SET "profileNameNextCheckAt"=$1', [NOW]);

    it('runs without a profile feature flag after deployment', async () => {
      await user();
      await new ProfileNameReviewService(db).tick(NOW);
      expect(await alerts()).toHaveLength(1);
    });
    it('respects quiet hours and disables the legacy cron under BullMQ', async () => {
      await user();
      await service.tick(new Date('2026-11-30T21:00:00Z'));
      await new ProfileNameReviewScheduler(config, service).scheduledTick();
      expect(await alerts()).toHaveLength(0);
    });
    it('keeps the API cron fallback only when BullMQ is disabled', async () => {
      const legacy = new ProfileNameReviewService(db);
      const tick = jest.spyOn(legacy, 'tick').mockResolvedValue(undefined);
      await new ProfileNameReviewScheduler(new ConfigService({ BULLMQ_ENABLED: 'false' }), legacy).scheduledTick();
      expect(tick).toHaveBeenCalledTimes(1);
    });
    it('atomically creates one private, nonurgent outbox reminder across concurrent ticks', async () => {
      const id = await user();
      await Promise.all(Array.from({ length: 3 }, () => service.tick(NOW)));
      const rows = await alerts();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: id,
        fcmToken: '',
        isAutomatic: true,
        status: 'pending',
        data: { type: 'profile_name_review' },
      });
      expect(JSON.stringify(rows)).not.toContain('XZCXZCXZ');
      expect(JSON.stringify(rows)).not.toContain('synthetic-token');
      expect(
        await isProfileNameReviewDeliverable(db.manager, rows[0], NOW),
      ).toBe(true);
      const [account] = await db.query('SELECT * FROM users WHERE id=$1', [id]);
      expect(account.profileNameReminderCount).toBe(1);
      expect(account.profileNameNextCheckAt.getTime()).toBe(
        NOW.getTime() + DAY,
      );
    });
    it('enforces seven days and at most three reminders for an unchanged profile', async () => {
      await user();
      for (const days of [0, 1, 6, 7, 8, 14, 21, 28]) {
        await due();
        await service.tick(new Date(NOW.getTime() + days * DAY));
      }
      expect(await alerts()).toHaveLength(3);
    });
    it('does not contact valid, KYC-approved, deleted, suspended, inactive or admin accounts', async () => {
      await user('Ng', 'EUGÈNE');
      const kyc = await user();
      await db.query(
        'INSERT INTO kyc_documents("userId",status) VALUES ($1,\'approved\')',
        [kyc],
      );
      for (const change of [
        '"isActive"=false',
        '"deletedAt"=now()',
        "status='suspended'",
        "role='admin'",
      ]) {
        const id = await user();
        await db.query(`UPDATE users SET ${change} WHERE id=$1`, [id]);
      }
      await user('XZCXZCXZ', 'ZXCXZC', null);
      await service.tick(NOW);
      expect(await alerts()).toHaveLength(0);
    });
    it.each([
      '"firstName"=\'Jean\',"lastName"=\'Ng\'',
      '"isActive"=false',
      '"deletedAt"=now()',
      "status='suspended'",
      "role='admin'",
      '"firstName"=\'QWERTY\'',
    ])(
      'suppresses stale reminders when current account changes (%s)',
      async (change) => {
        const id = await user();
        await service.tick(NOW);
        const [alert] = await alerts();
        await db.query(`UPDATE users SET ${change} WHERE id=$1`, [id]);
        expect(
          await isProfileNameReviewDeliverable(db.manager, alert, NOW),
        ).toBe(false);
      },
    );
    it('suppresses expired, night-time or newly KYC-approved reminders', async () => {
      const id = await user();
      await service.tick(NOW);
      const [alert] = await alerts();
      expect(
        await isProfileNameReviewDeliverable(
          db.manager,
          alert,
          new Date(NOW.getTime() + DAY),
        ),
      ).toBe(false);
      expect(
        await isProfileNameReviewDeliverable(
          db.manager,
          alert,
          new Date('2026-11-30T19:00:00Z'),
        ),
      ).toBe(false);
      await db.query(
        'INSERT INTO kyc_documents("userId",status) VALUES ($1,\'approved\')',
        [id],
      );
      expect(await isProfileNameReviewDeliverable(db.manager, alert, NOW)).toBe(
        false,
      );
    });
    it('resets reminder state after correction', async () => {
      const id = await user();
      await service.tick(NOW);
      await db.query(
        'UPDATE users SET "firstName"=\'Jean\',"lastName"=\'Ng\' WHERE id=$1',
        [id],
      );
      await due();
      await service.tick(new Date(NOW.getTime() + DAY));
      const [row] = await db.query('SELECT * FROM users WHERE id=$1', [id]);
      expect(row).toMatchObject({
        profileNameReminderCount: 0,
        profileNameReminderAt: null,
        profileNameReminderFingerprint: null,
      });
      expect(await alerts()).toHaveLength(1);
    });
    it('bounds each scan to 100 accounts and processes the remainder on the next tick', async () => {
      await db.query(
        `INSERT INTO users("firstName","lastName","fcmToken","profileNameNextCheckAt")
      SELECT 'XZCXZCXZ','ZXCXZC','synthetic-token',$1 FROM generate_series(1,105)`,
        [NOW],
      );
      await service.tick(NOW);
      expect(await alerts()).toHaveLength(100);
      await service.tick(NOW);
      expect(await alerts()).toHaveLength(105);
    });
    it('rolls back the outbox and counter together if the transaction fails', async () => {
      await user();
      await db.query(
        'ALTER TABLE users ADD CONSTRAINT fail_review_for_test CHECK ("profileNameReminderCount"=0)',
      );
      try {
        await expect(service.tick(NOW)).rejects.toThrow();
        expect(await alerts()).toHaveLength(0);
        const [row] = await db.query(
          'SELECT "profileNameReminderCount" FROM users',
        );
        expect(row.profileNameReminderCount).toBe(0);
      } finally {
        await db.query(
          'ALTER TABLE users DROP CONSTRAINT fail_review_for_test',
        );
      }
      await service.tick(NOW);
      expect(await alerts()).toHaveLength(1);
    });
    (process.env.JOBS_TEST_REDIS_URL ? it : it.skip)(
      'dispatches through real BullMQ and two replicas without duplicate reminders or PII in Redis',
      async () => {
        const url = new URL(process.env.JOBS_TEST_REDIS_URL!);
        if (url.hostname !== '127.0.0.1' || !url.password)
          throw Error('Disposable loopback Redis required');
        await user();
        const settings = jobsSettings(
          new ConfigService<Record<string | symbol, unknown>>({
            NODE_ENV: 'test',
            BULLMQ_REDIS_URL: url.toString(),
            BULLMQ_PREFIX: `profile-test-${randomUUID()}`,
            REDIS_URL: 'redis://127.0.0.1:1/0',
          }),
        );
        const handlers = {
          'sms-marketing-v1': async () => {},
          'kyc-evidence-v1': async () => {},
          'profile-name-review-v1': () => service.tick(NOW),
          'app-updates-v1': async () => {},
          'ongoing-trip-expiry-v1': async () => {},
          'kyc-review-sync-v1': async () => {},
          'store-imports-v1': async () => {},
          'safety-admin-sms-v1': async () => {},
        };
        const a = new JobsRuntime(settings, handlers, () => {}),
          b = new JobsRuntime(settings, handlers, () => {});
        const client = new Redis({ ...settings.connection, maxRetriesPerRequest: 1 });
        const queue = new Queue('profile-name-review-v1', {
          connection: client,
          prefix: settings.prefix,
        });
        try {
          await a.start();
          await b.start();
          for (let i = 0; i < 3; i++)
            await queue.add('profile-name-review-v1', { version: 1 });
          const deadline = Date.now() + 15000;
          while (
            (await queue.getJobCounts('wait', 'active')).wait ||
            (await queue.getJobCounts('wait', 'active')).active
          ) {
            if (Date.now() > deadline) throw Error('Profile job timeout');
            await new Promise((resolve) => setTimeout(resolve, 30));
          }
          expect(await queue.getJobSchedulersCount()).toBe(1);
          expect(await queue.getGlobalConcurrency()).toBe(1);
          expect(await alerts()).toHaveLength(1);
          expect(await queue.getJobs(['failed'])).toHaveLength(0);
          for (const job of await queue.getJobs([
            'completed',
            'delayed',
            'wait',
          ]))
            expect(job.data).toEqual({ version: 1 });
        } finally {
          await Promise.all([a.stop(), b.stop()]);
          await queue.close();
          client.disconnect();
        }
      },
    );
  },
);
