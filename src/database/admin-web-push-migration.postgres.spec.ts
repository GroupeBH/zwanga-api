import { randomUUID } from 'node:crypto';
import { DataSource, QueryRunner } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { AdminWebPush1780000163000 } from './migrations/1780000163000-AdminWebPush';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'AdminWebPush recovery on disposable PostgreSQL',
  () => {
    const cluster = new IsolatedPostgres(bin!);
    const migration = new AdminWebPush1780000163000();
    let db: DataSource;
    const ids = {
      user: randomUUID(),
      notification: randomUUID(),
      subscription: randomUUID(),
      delivery: randomUUID(),
    };

    beforeAll(async () => {
      const base = await cluster.start();
      db = await new DataSource({
        ...base.options,
        migrations: [AdminWebPush1780000163000],
        migrationsTableName: 'typeorm_migrations',
        migrationsTransactionMode: 'each',
      }).initialize();
      await db.query(`CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE notifications(id uuid PRIMARY KEY, "userId" uuid, "createdAt" timestamptz DEFAULT now(), data jsonb)`);
      await db.query('INSERT INTO users(id) VALUES ($1)', [ids.user]);
      await db.query(
        'INSERT INTO notifications(id,"userId",data) VALUES ($1,$2,$3)',
        [ids.notification, ids.user, { type: 'field_request_created' }],
      );
    }, 90000);
    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      await cluster.stop();
    }, 45000);
    beforeEach(async () => {
      // Only the known tables of this fresh, loopback fixture. Never application data.
      await db.query(`DROP TABLE IF EXISTS admin_web_push_deliveries;
      DROP TABLE IF EXISTS admin_web_push_subscriptions;
      DROP INDEX IF EXISTS "IDX_admin_web_push_user";
      DROP INDEX IF EXISTS "IDX_admin_web_push_due";
      DROP INDEX IF EXISTS "IDX_notifications_field_requests";
      DROP TABLE IF EXISTS typeorm_migrations`);
    });
    async function directUp() {
      const runner = db.createQueryRunner();
      try {
        await migration.up(runner);
      } finally {
        await runner.release();
      }
    }
    async function seed() {
      await db.query(
        `INSERT INTO admin_web_push_subscriptions(id,"userId",endpoint,p256dh,auth)
      VALUES ($1,$2,'https://example.test/push','synthetic-key','synthetic-auth')`,
        [ids.subscription, ids.user],
      );
      await db.query(
        `INSERT INTO admin_web_push_deliveries(id,"notificationId","subscriptionId",status,attempts,"leaseToken")
      VALUES($1,$2,$3,'sent',2,$4)`,
        [ids.delivery, ids.notification, ids.subscription, randomUUID()],
      );
    }
    async function snapshot() {
      return {
        subscriptions: await db.query(
          'SELECT * FROM admin_web_push_subscriptions ORDER BY id',
        ),
        deliveries: await db.query(
          'SELECT * FROM admin_web_push_deliveries ORDER BY id',
        ),
      };
    }
    async function recorded() {
      return db.query('SELECT name FROM typeorm_migrations');
    }

    it('creates a fresh schema and TypeORM records it exactly once', async () => {
      expect(await db.runMigrations()).toHaveLength(1);
      expect(await recorded()).toEqual([{ name: migration.name }]);
      expect(await db.runMigrations()).toHaveLength(0);
      await seed();
      await expect(
        db.query(
          `INSERT INTO admin_web_push_deliveries("notificationId","subscriptionId") VALUES ($1,$2)`,
          [ids.notification, ids.subscription],
        ),
      ).rejects.toMatchObject({ driverError: { code: '23505' } });
      await expect(
        db.query("UPDATE admin_web_push_deliveries SET status='invalid'"),
      ).rejects.toMatchObject({ driverError: { code: '23514' } });
    });
    it('adopts existing compatible tables with no receipt and preserves deliveries, keys and timestamps', async () => {
      await directUp();
      await seed();
      const before = await snapshot();
      expect(await db.runMigrations()).toHaveLength(1);
      await directUp();
      expect(await snapshot()).toEqual(before);
      expect(await recorded()).toEqual([{ name: migration.name }]);
    });
    it('recreates missing indexes without modifying any stored row', async () => {
      await directUp();
      await seed();
      const before = await snapshot();
      await db.query(`DROP INDEX "IDX_admin_web_push_user"; DROP INDEX "IDX_admin_web_push_due";
      DROP INDEX "IDX_notifications_field_requests"`);
      await db.runMigrations();
      expect(await snapshot()).toEqual(before);
      expect(
        await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname=current_schema()
      AND indexname IN ('IDX_admin_web_push_user','IDX_admin_web_push_due','IDX_notifications_field_requests')`),
      ).toHaveLength(3);
    });
    it('completes a partial installation with subscriptions only', async () => {
      await directUp();
      await seed();
      const { subscriptions } = await snapshot();
      await db.query('DROP TABLE admin_web_push_deliveries');
      await db.runMigrations();
      expect(await snapshot()).toEqual({ subscriptions, deliveries: [] });
    });
    it.each([
      [
        'nullable key',
        'ALTER TABLE admin_web_push_subscriptions ALTER COLUMN auth DROP NOT NULL',
      ],
      [
        'wrong type',
        'ALTER TABLE admin_web_push_subscriptions ALTER COLUMN endpoint TYPE varchar(2048)',
      ],
      [
        'wrong default',
        "ALTER TABLE admin_web_push_subscriptions ALTER COLUMN auth SET DEFAULT 'synthetic-private-default'",
      ],
      [
        'missing column',
        'ALTER TABLE admin_web_push_subscriptions DROP COLUMN "updatedAt"',
      ],
      [
        'missing uniqueness',
        'ALTER TABLE admin_web_push_subscriptions DROP CONSTRAINT admin_web_push_subscriptions_endpoint_key',
      ],
      [
        'missing foreign key',
        'ALTER TABLE admin_web_push_deliveries DROP CONSTRAINT "admin_web_push_deliveries_notificationId_fkey"',
      ],
      [
        'unvalidated foreign key',
        `ALTER TABLE admin_web_push_deliveries DROP CONSTRAINT "admin_web_push_deliveries_notificationId_fkey";
      ALTER TABLE admin_web_push_deliveries ADD FOREIGN KEY ("notificationId") REFERENCES notifications(id) ON DELETE CASCADE NOT VALID`,
      ],
      [
        'weaker status check',
        `ALTER TABLE admin_web_push_deliveries DROP CONSTRAINT admin_web_push_deliveries_status_check;
      ALTER TABLE admin_web_push_deliveries ADD CHECK (length(status)>0)`,
      ],
      [
        'wrong index predicate',
        `DROP INDEX "IDX_admin_web_push_due";
      CREATE INDEX "IDX_admin_web_push_due" ON admin_web_push_deliveries("retryAt",id) WHERE status='sent'`,
      ],
      [
        'wrong index table',
        `DROP INDEX "IDX_admin_web_push_user";
      CREATE INDEX "IDX_admin_web_push_user" ON notifications("userId")`,
      ],
    ])(
      'rejects %s before recording a receipt or changing rows',
      async (_name, sql) => {
        await directUp();
        await seed();
        await db.query(sql);
        const before = await snapshot();
        await expect(db.runMigrations()).rejects.toThrow(
          'ADMIN_WEB_PUSH_SCHEMA_MISMATCH',
        );
        expect(await recorded()).toEqual([]);
        expect(await snapshot()).toEqual(before);
      },
    );
    it('does not include a drifted secret default in its error', async () => {
      await directUp();
      await db.query(
        "ALTER TABLE admin_web_push_subscriptions ALTER COLUMN auth SET DEFAULT 'synthetic-private-default'",
      );
      const error = await directUp().catch((e) => e);
      expect(error.message).toContain('ADMIN_WEB_PUSH_SCHEMA_MISMATCH');
      expect(error.message).not.toContain('synthetic-private-default');
    });
    it('rolls back newly created objects if a later statement fails, including direct calls', async () => {
      await db.query(
        'ALTER TABLE notifications RENAME COLUMN "createdAt" TO unavailable',
      );
      try {
        await expect(directUp()).rejects.toThrow();
        expect(
          await db.query(`SELECT to_regclass('admin_web_push_subscriptions') AS subscriptions,
        to_regclass('admin_web_push_deliveries') AS deliveries`),
        ).toEqual([{ subscriptions: null, deliveries: null }]);
      } finally {
        await db.query(
          'ALTER TABLE notifications RENAME COLUMN unavailable TO "createdAt"',
        );
      }
    });
    it('does not commit a transaction owned by the migration executor', async () => {
      const runner: QueryRunner = db.createQueryRunner();
      await runner.startTransaction();
      try {
        await migration.up(runner);
        expect(runner.isTransactionActive).toBe(true);
        await runner.rollbackTransaction();
        expect(
          await db.query(
            "SELECT to_regclass('admin_web_push_subscriptions') AS name",
          ),
        ).toEqual([{ name: null }]);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
    });
    it('serializes concurrent direct applications without a duplicate table error', async () => {
      await Promise.all([directUp(), directUp()]);
      await seed();
      expect((await snapshot()).subscriptions).toHaveLength(1);
    });
    it('supports the original down/up lifecycle on a disposable empty schema', async () => {
      await db.runMigrations();
      await db.undoLastMigration();
      expect(await recorded()).toEqual([]);
      expect(
        await db.query(
          "SELECT to_regclass('admin_web_push_subscriptions') AS name",
        ),
      ).toEqual([{ name: null }]);
      expect(await db.runMigrations()).toHaveLength(1);
    });
  },
);
