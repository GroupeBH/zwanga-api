import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { TeamOperations1780000184000 } from '../database/migrations/1780000184000-TeamOperations';
import { FieldCohorts } from './field-cohorts';
import { fieldMonth } from './field-performance-period';
import {
  Publication,
  TeamDirectoryController,
  TeamEditorController,
} from './team-directory.controller';
import { ValidationPipe } from '@nestjs/common';
import { InternalTeamsController } from './internal-teams.controller';
import { PartnersService } from './partners.service';

describe('public team approval with application pipe settings', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const parse = (authorized: unknown) =>
    pipe.transform(
      { action: 'publish', revision: 1, authorized },
      { type: 'body', metatype: Publication },
    );
  it.each(['false', 'true', false, 1, '1', null, undefined])(
    'refuses %p',
    async (value) => {
      await expect(parse(value)).rejects.toThrow();
    },
  );
  it('accepts a real JSON true', async () => {
    await expect(parse(true)).resolves.toMatchObject({ authorized: true });
  });
});

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'team operations in disposable PostgreSQL',
  () => {
    const pg = new IsolatedPostgres(bin!);
    let db: DataSource;
    const admin = randomUUID(),
      a = randomUUID(),
      b = randomUUID();
    const agent = randomUUID(),
      other = randomUUID(),
      driver = randomUUID(),
      period = fieldMonth();
    const migration = new TeamOperations1780000184000();

    beforeAll(async () => {
      db = await pg.start();
      await db.query(`
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text,"lastName" text,role text DEFAULT 'driver',
        status text DEFAULT 'active',"isActive" boolean DEFAULT true,"deletedAt" timestamp,"passwordChangeRequired" boolean DEFAULT false);
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,status text DEFAULT 'ACTIVE',
        "partnerTypes" jsonb DEFAULT '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]');
      CREATE TABLE partner_members("organizationId" uuid,"userId" uuid,role text DEFAULT 'FIELD_AGENT',
        zones jsonb DEFAULT '[]',status text DEFAULT 'ACTIVE');
      CREATE TABLE referral_profiles("userId" uuid PRIMARY KEY,"referredByUserId" uuid,"referredAt" timestamp);
      CREATE TABLE vehicles("ownerId" uuid,"isActive" boolean);
      CREATE TABLE kyc_documents("userId" uuid,id uuid DEFAULT gen_random_uuid(),status text,provider text DEFAULT 'legacy',"diditSessionStatus" text,"createdAt" timestamp DEFAULT now());
      CREATE TABLE trips("driverId" uuid,status text,"completedAt" timestamp);
    `);
      await db.query('INSERT INTO users(id) VALUES ($1),($2),($3),($4)', [
        admin,
        agent,
        other,
        driver,
      ]);
      await db.query('INSERT INTO partner_organizations(id) VALUES ($1),($2)', [
        a,
        b,
      ]);
      await db.query(
        'INSERT INTO partner_members("organizationId","userId") VALUES ($1,$2)',
        [a, agent],
      );
      const runner = db.createQueryRunner();
      try {
        await migration.up(runner);
      } finally {
        await runner.release();
      }
    }, 60000);
    afterAll(async () => {
      await pg.stop();
    }, 60000);

    it('preserves attribution on transfer, limits visibility and rejects self-set goals', async () => {
      const service = new FieldCohorts(db, {
        fieldMember: () => Promise.resolve({ role: 'FIELD_AGENT' }),
      } as unknown as PartnersService);
      await db.query(
        'INSERT INTO partner_members("organizationId","userId") VALUES ($1,$2)',
        [a, other],
      );
      await service.goal(admin, a, { period, goal: 10 });
      await service.goal(admin, a, { period, goal: 15 });
      await service.goal(admin, a, { period, goal: 3, agentId: agent });
      await expect(
        service.goal(agent, a, { period, goal: 4, agentId: agent }),
      ).rejects.toThrow();
      await db.query(
        "INSERT INTO referral_profiles VALUES ($1,$2,timezone('UTC',clock_timestamp()))",
        [driver, agent],
      );
      await db.query(
        "INSERT INTO trips VALUES ($1,'completed',timezone('UTC',clock_timestamp())),($1,'completed',timezone('UTC',clock_timestamp()))",
        [driver],
      );
      await db.query('INSERT INTO vehicles VALUES ($1,true),($1,true)', [
        driver,
      ]);
      await db.query(
        'INSERT INTO kyc_documents("userId",status) VALUES ($1,\'approved\')',
        [driver],
      );
      // PostgreSQL clock can be more precise than JS Date.
      await db.query('SELECT pg_sleep(0.01)');
      const mine = await service.report(a, period, agent);
      expect(mine.items).toMatchObject([
        {
          agent,
          recruited: 1,
          converted: 1,
          ready: 1,
          eligible7: 0,
          eligible30: 0,
        },
      ]);
      expect(mine.goals).toMatchObject([{ agent, goal: 3 }]);
      expect((await service.report(a, period, other)).items).toHaveLength(0);
      await expect(service.report(b, period, agent)).rejects.toThrow();
      await service.changeRole(a, agent, { role: 'FIELD_SUPERVISOR' });
      await expect(service.report(a, period, agent)).rejects.toThrow(); // stale role
      await db.query('DELETE FROM partner_members WHERE "userId"=$1', [agent]);
      await db.query(
        'INSERT INTO partner_members("organizationId","userId") VALUES ($1,$2)',
        [b, agent],
      );
      const first = await service.report(a, period);
      expect(first.items).toMatchObject([
        { agent, converted: 1, role: 'FIELD_AGENT' },
      ]);
      expect(first.history.filter((row) => row.agent === agent)).toHaveLength(
        2,
      );
      expect(first.goals).toContainEqual({ agent: null, goal: 15, period });
      expect((await service.report(b, period)).items).toHaveLength(0);
    });

    it('quarantines ambiguous allocations and ignores an unstarted verification', async () => {
      const service = new FieldCohorts(db, {} as PartnersService);
      const recruit = randomUUID(),
        second = randomUUID(),
        other = randomUUID();
      await db.query('INSERT INTO users(id) VALUES ($1)', [other]);
      await db.query(
        'INSERT INTO partner_members("organizationId","userId") VALUES ($1,$2)',
        [a, other],
      );
      await db.query('INSERT INTO users(id) VALUES ($1),($2)', [
        recruit,
        second,
      ]);
      await db.query(
        "INSERT INTO referral_profiles VALUES ($1,$2,timezone('UTC',clock_timestamp()))",
        [recruit, other],
      );
      await db.query(
        `INSERT INTO kyc_documents("userId",status,provider,"diditSessionStatus")
      VALUES ($1,'pending','didit','NOT_STARTED')`,
        [recruit],
      );
      await db.query(
        'INSERT INTO partner_members("organizationId","userId") VALUES ($1,$2)',
        [b, other],
      );
      await db.query(
        "INSERT INTO referral_profiles VALUES ($1,$2,timezone('UTC',clock_timestamp()))",
        [second, other],
      );
      await db.query('SELECT pg_sleep(0.01)');
      const report = await service.report(a, period);
      expect(report.items.filter((row) => row.agent === other)).toMatchObject([
        { recruited: 1, submitted: 0 },
      ]);
      expect(
        (await service.report(b, period)).items.filter(
          (row) => row.agent === other,
        ),
      ).toHaveLength(0);
    });

    it('only active super admins can manage existing staff, including lead replacement and audit', async () => {
      const teams = new InternalTeamsController(db);
      const employee = randomUUID(),
        supervisor = randomUUID(),
        secondLead = randomUUID();
      await db.query(
        `INSERT INTO users(id,role,"firstName") VALUES ($1,'marketer','Équipe'),($2,'super_admin','Direction'),($3,'admin','Relais')`,
        [employee, supervisor, secondLead],
      );
      const req = { user: { userId: supervisor } };
      await expect(
        teams.list({ user: { userId: secondLead } }),
      ).rejects.toThrow();
      await expect(
        teams.create(req, { name: 'Interne', leadId: driver }),
      ).rejects.toThrow();
      const { teamId } = await teams.create(req, {
        name: 'Interne',
        leadId: employee,
      });
      await expect(
        teams.assign(req, teamId, {
          userId: driver,
          position: 'Externe',
          status: 'ACTIVE',
          revision: 1,
        }),
      ).rejects.toThrow();
      await expect(
        teams.assign(req, teamId, {
          userId: employee,
          position: 'Coordination',
          status: 'REMOVED',
          revision: 1,
        }),
      ).rejects.toThrow();
      await teams.assign(req, teamId, {
        userId: secondLead,
        position: 'Opérations',
        status: 'ACTIVE',
        revision: 1,
      });
      await expect(
        teams.edit(req, teamId, {
          leadId: secondLead,
          name: 'Interne',
          status: 'ACTIVE',
          revision: 1,
        }),
      ).rejects.toThrow();
      await teams.edit(req, teamId, {
        leadId: secondLead,
        name: 'Interne',
        status: 'ACTIVE',
        revision: 2,
      });
      await teams.assign(req, teamId, {
        userId: employee,
        position: 'Coordination',
        status: 'REMOVED',
        revision: 3,
      });
      await teams.edit(req, teamId, {
        leadId: secondLead,
        name: 'Interne',
        status: 'ARCHIVED',
        revision: 4,
      });
      await expect(
        teams.assign(req, teamId, {
          userId: employee,
          position: 'Support',
          status: 'ACTIVE',
          revision: 5,
        }),
      ).rejects.toThrow();
      const report = await teams.detail(req, teamId, {});
      expect(report.events).toHaveLength(5);
      expect(
        report.events.every(
          (e) => e.actor === supervisor && e.author === 'Direction',
        ),
      ).toBe(true);
      expect(report.members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ userId: employee, status: 'REMOVED' }),
        ]),
      );
      expect((await teams.list(req)).teams).toMatchObject([
        { leadId: secondLead, status: 'ARCHIVED' },
      ]);
      expect(
        await db.query('SELECT role FROM users WHERE id=$1', [employee]),
      ).toEqual([{ role: 'marketer' }]);
      expect((await new TeamDirectoryController(db).read()).items).toEqual([]);
      await db.query('UPDATE users SET "isActive"=false WHERE id=$1', [
        supervisor,
      ]);
      await expect(teams.list(req)).rejects.toThrow();
    });

    it('publishes approved snapshots only, never leaks draft or audit fields, rejects stale edits', async () => {
      const editor = new TeamEditorController(db),
        directory = new TeamDirectoryController(db);
      const req = { user: { userId: admin } };
      const input = {
        name: 'Test',
        position: 'Ops',
        rank: 0,
        bio: 'Essai',
        revision: 0,
      };
      const { id } = await editor.save(req, input);
      expect((await directory.read()).items).toEqual([]);
      await expect(
        editor.publish(req, id, { action: 'publish', revision: 1 }),
      ).rejects.toThrow();
      await editor.publish(req, id, {
        action: 'publish',
        authorized: true,
        revision: 1,
      });
      await editor.save(req, { ...input, id, revision: 2, name: 'Brouillon' });
      expect((await directory.read()).items).toEqual([
        { name: 'Test', position: 'Ops', bio: 'Essai', photo: null },
      ]);
      await expect(
        editor.publish(req, id, {
          action: 'publish',
          authorized: true,
          revision: 2,
        }),
      ).rejects.toThrow();
      await editor.publish(req, id, { action: 'withdraw', revision: 3 });
      expect((await directory.read()).items).toEqual([]);
      expect(await db.query('SELECT id FROM public_team_events')).toHaveLength(
        4,
      );
    });
  },
);
