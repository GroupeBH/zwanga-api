import { IsolatedPostgres } from '../../test/isolated-postgres';
import { databaseMigrations } from './migrations';
import { runLockedMigrations } from './migration-lock';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'operations upgrades on isolated PostgreSQL',
  () => {
    const cluster = new IsolatedPostgres(bin!);
    afterAll(() => cluster.stop());
    it('preserves existing rows, records the three migrations once and supports legacy writes', async () => {
      const db = await cluster.start();
      await db.query(`
      CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE partner_members("organizationId" uuid, "userId" uuid, role text, zones jsonb, status text);
      CREATE TABLE sms_campaign_recipients("userId" uuid, "sentAt" timestamptz);
      CREATE TABLE app_update_installations("userId" uuid, "mobileMetadata" jsonb DEFAULT '{}',
        "updatedAt" timestamptz DEFAULT now(), "tokenHash" text, enabled boolean, sequence bigint, version text);
      INSERT INTO users DEFAULT VALUES;
      INSERT INTO partner_organizations DEFAULT VALUES;
      INSERT INTO partner_members SELECT p.id, u.id, 'FIELD_AGENT', '[]', 'ACTIVE'
        FROM partner_organizations p CROSS JOIN users u;
      INSERT INTO app_update_installations("userId",enabled,sequence,version) SELECT id,false,1,'1' FROM users;
      INSERT INTO sms_campaign_recipients SELECT id,now() FROM users;
    `);
      const migrations = databaseMigrations.filter((m) => {
        const time = Number(m.name.slice(-13));
        return time >= 1780000184000 && time <= 1780000186000;
      });
      expect(migrations.map((m) => m.name)).toEqual([
        'TeamOperations1780000184000',
        'PersonalDocuments1780000185000',
        'RetentionSignals1780000186000',
      ]);
      db.setOptions({ migrations, migrationsTransactionMode: 'each' });
      await (
        db as unknown as { buildMetadatas(): Promise<void> }
      ).buildMetadatas();
      await expect(runLockedMigrations(db)).resolves.toHaveLength(3);
      await expect(runLockedMigrations(db)).resolves.toHaveLength(0);
      await db.query(`UPDATE partner_members SET role='FIELD_SUPERVISOR';
      UPDATE app_update_installations SET "updatedAt"=clock_timestamp(), version='2'`);
      expect(
        await db.query(
          'SELECT role,baseline FROM field_assignment_history ORDER BY id',
        ),
      ).toEqual([
        { role: 'FIELD_AGENT', baseline: true },
        { role: 'FIELD_SUPERVISOR', baseline: false },
      ]);
      expect(
        await db.query(`SELECT "retentionSignals"->0->>'event' AS event, "invalidSince"
      FROM app_update_installations`),
      ).toEqual([{ event: 'version_changed', invalidSince: null }]);
      expect(
        await db.query('SELECT count(*)::int n FROM sms_campaign_recipients'),
      ).toEqual([{ n: 1 }]);
      for (const table of [
        'retention_choices',
        'public_team_profiles',
        'personal_documents',
        'internal_teams',
      ]) {
        expect(await db.query('SELECT count(*)::int n FROM ' + table)).toEqual([
          { n: 0 },
        ]);
      }
    }, 120000);
  },
);
