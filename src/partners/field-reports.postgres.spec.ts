import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ROLES_KEY } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';
import { PartnerFieldWorkspace1780000117000 } from '../database/migrations/1780000117000-PartnerFieldWorkspace';
import { FieldReportRevisions1780000162000 } from '../database/migrations/1780000162000-FieldReportRevisions';
import { PartnersService } from './partners.service';
import {
  AdminFieldReportsController,
  FieldReportsController,
} from './field-reports.controller';
import {
  FIELD_REPORT_EDIT_DAYS,
  FieldReportsService,
  addDays,
  kinshasaDay,
} from './field-reports.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'field daily reports: versions kept for Zwanga admins, latest only for agents',
  () => {
    const pg = new IsolatedPostgres(bin!);
    let db: DataSource, app: INestApplication;
    let org: string,
      agent: string,
      other: string,
      supervisor: string,
      admin: string,
      outsider: string;
    const today = kinshasaDay();
    const yesterday = addDays(today, -1);
    const migrate = async (step: 'up' | 'down') => {
      const runner = db.createQueryRunner();
      try {
        await new FieldReportRevisions1780000162000()[step](runner);
      } finally {
        await runner.release();
      }
    };

    beforeAll(async () => {
      db = await pg.start();
      await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text,"lastName" text);
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,status text DEFAULT 'ACTIVE',"partnerTypes" jsonb DEFAULT '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]');
      CREATE TABLE partner_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"organizationId" uuid,"userId" uuid,role text,status text DEFAULT 'ACTIVE');`);
      const runner = db.createQueryRunner();
      try {
        await new PartnerFieldWorkspace1780000117000().up(runner);
      } finally {
        await runner.release();
      }
      await migrate('up');
      const members = {
        findOne: async ({ where }) =>
          (
            await db.query(
              `SELECT m.*,to_jsonb(o) AS organization FROM partner_members m JOIN partner_organizations o ON o.id=m."organizationId"
      WHERE m."organizationId"=$1 AND m."userId"=$2 AND m.status=$3`,
              [where.organizationId, where.userId, where.status],
            )
          )[0],
      };
      const partners = new PartnersService(
        {} as any,
        members as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      const mod = await Test.createTestingModule({
        controllers: [FieldReportsController, AdminFieldReportsController],
        providers: [
          {
            provide: FieldReportsService,
            useValue: new FieldReportsService(db, partners),
          },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate(ctx) {
            const r = ctx.switchToHttp().getRequest();
            if (!r.headers['x-test-user']) throw new UnauthorizedException();
            r.user = {
              userId: r.headers['x-test-user'],
              role: r.headers['x-test-user'] === admin ? 'admin' : 'passenger',
            };
            return true;
          },
        })
        .compile();
      app = mod.createNestApplication();
      app.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      await app.init();
    }, 90000);
    afterAll(async () => {
      if (app) await app.close();
      await pg.stop();
    }, 40000);
    beforeEach(async () => {
      await db.query(
        'TRUNCATE users,partner_organizations,partner_members,partner_field_daily_reports,partner_field_report_revisions CASCADE',
      );
      [org, agent, other, supervisor, admin, outsider] = Array.from(
        { length: 6 },
        () => randomUUID(),
      );
      for (const id of [agent, other, supervisor, admin, outsider])
        await db.query('INSERT INTO users(id) VALUES($1)', [id]);
      await db.query('INSERT INTO partner_organizations(id) VALUES($1)', [org]);
      for (const [id, role] of [
        [agent, 'FIELD_AGENT'],
        [other, 'FIELD_AGENT'],
        [supervisor, 'FIELD_SUPERVISOR'],
      ]) {
        await db.query(
          'INSERT INTO partner_members("organizationId","userId",role) VALUES($1,$2,$3)',
          [org, id, role],
        );
      }
    });

    const http = () => request(app.getHttpServer());
    const report = (overrides: Record<string, unknown> = {}) => ({
      reportDate: today,
      contactsCount: 4,
      zone: 'Gombe',
      summary: 'Quatre conducteurs rencontrés au rond-point.',
      ...overrides,
    });
    const save = (body: Record<string, unknown> = report(), who = agent) =>
      http()
        .post(`/partners/organizations/${org}/field/reports`)
        .set('x-test-user', who)
        .send(body);
    const list = (who = agent) =>
      http()
        .get(`/partners/organizations/${org}/field/reports`)
        .set('x-test-user', who);
    const adminList = (who = admin, organization = org) =>
      http()
        .get(`/partners/admin/organizations/${organization}/field/reports`)
        .set('x-test-user', who);
    const revisions = (reportId: string, who = admin, organization = org) =>
      http()
        .get(
          `/partners/admin/organizations/${organization}/field/reports/${reportId}/revisions`,
        )
        .set('x-test-user', who);

    it('creates version 1, then keeps every change for admins while the agent sees only the latest', async () => {
      const first = (await save().expect(201)).body;
      expect(first).toMatchObject({
        reportDate: today,
        contactsCount: 4,
        modifiedAt: null,
        editableUntil: addDays(today, FIELD_REPORT_EDIT_DAYS),
      });
      expect(first).not.toHaveProperty('revisionCount');

      const second = (
        await save(
          report({
            contactsCount: 6,
            summary: 'Six conducteurs rencontrés, deux inscrits.',
            obstacles: 'Pluie',
          }),
        ).expect(201)
      ).body;
      expect(second).toMatchObject({
        id: first.id,
        contactsCount: 6,
        obstacles: 'Pluie',
        modifiedAt: expect.any(String),
      });
      const mine = (await list().expect(200)).body.items;
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        contactsCount: 6,
        summary: 'Six conducteurs rencontrés, deux inscrits.',
      });
      expect(mine[0]).not.toHaveProperty('revisionCount');

      expect((await adminList().expect(200)).body.items[0]).toMatchObject({
        id: first.id,
        revisionCount: 2,
        contactsCount: 6,
      });
      const history = (await revisions(first.id).expect(200)).body;
      expect(
        history.items.map((item) => [
          item.revision,
          item.contactsCount,
          item.obstacles,
        ]),
      ).toEqual([
        [2, 6, 'Pluie'],
        [1, 4, null],
      ]);
      expect(history.items[1].summary).toBe(
        'Quatre conducteurs rencontrés au rond-point.',
      );
      expect(history.report).toMatchObject({ id: first.id, revisionCount: 2 });
    });

    it('does not create a version when the same content is sent again', async () => {
      const first = (await save().expect(201)).body;
      const again = (
        await save(
          report({
            zone: ' Gombe ',
            summary: '  Quatre conducteurs rencontrés au rond-point.  ',
          }),
        ).expect(201)
      ).body;
      expect(again).toMatchObject({
        id: first.id,
        updatedAt: first.updatedAt,
        modifiedAt: null,
      });
      expect((await revisions(first.id).expect(200)).body.items).toHaveLength(
        1,
      );
    });

    it('numbers concurrent changes without gaps', async () => {
      const id = (await save().expect(201)).body.id;
      await Promise.all(
        [5, 6, 7, 8].map((count) =>
          save(report({ contactsCount: count })).expect(201),
        ),
      );
      const history = (await revisions(id).expect(200)).body;
      expect(history.items.map((item) => item.revision)).toEqual([
        5, 4, 3, 2, 1,
      ]);
      expect(history.report.revisionCount).toBe(5);
    });

    it('allows catching up and editing for 7 days only', async () => {
      const limit = addDays(today, -FIELD_REPORT_EDIT_DAYS);
      await save(report({ reportDate: limit })).expect(201);
      await save(report({ reportDate: limit, contactsCount: 9 })).expect(201);
      const late = await save(
        report({ reportDate: addDays(limit, -1) }),
      ).expect(409);
      expect(late.body.message).toContain('7 jours');
      await save(report({ reportDate: addDays(today, 1) })).expect(400);
      await save(report({ reportDate: '2026-02-30' })).expect(400);
      await save(report({ summary: '   court   ' })).expect(400);
      // Un rapport clôturé reste figé même si l'agent tente de le réécrire.
      await db.query(`UPDATE partner_field_daily_reports SET "reportDate"=$1`, [
        addDays(limit, -1),
      ]);
      await save(
        report({ reportDate: addDays(limit, -1), contactsCount: 1 }),
      ).expect(409);
      expect(
        (
          await db.query(
            'SELECT count(*)::int n FROM partner_field_report_revisions',
          )
        )[0].n,
      ).toBe(2);
    });

    it('keeps reports private between agents, shows the team to supervisors and history to admins only', async () => {
      const mine = (await save().expect(201)).body;
      await save(
        report({
          reportDate: yesterday,
          summary: 'Rapport du collègue sur Lingwala.',
        }),
        other,
      ).expect(201);
      await save(
        report({ summary: 'Rapport du superviseur sur la tournée.' }),
        supervisor,
      ).expect(201);
      expect(
        (await list(agent).expect(200)).body.items.map((item) => item.agentId),
      ).toEqual([agent]);
      const team = (await list(supervisor).expect(200)).body.items;
      expect(team.map((item) => item.agentId).sort()).toEqual(
        [agent, other, supervisor].sort(),
      );
      expect(team.every((item) => !('revisionCount' in item))).toBe(true);
      await list(outsider).expect(403);
      await adminList(agent).expect(403);
      await revisions(mine.id, supervisor).expect(403);
      await http()
        .get(`/partners/organizations/${org}/field/reports`)
        .expect(401);
      const elsewhere = randomUUID();
      await db.query(`INSERT INTO partner_organizations(id) VALUES($1)`, [
        elsewhere,
      ]);
      await revisions(mine.id, admin, elsewhere).expect(404);
      await revisions(randomUUID()).expect(404);
      await db.query(
        `UPDATE partner_organizations SET "partnerTypes"='[{"type":"FLEET_OWNER","status":"ACTIVE"}]' WHERE id=$1`,
        [elsewhere],
      );
      await adminList(admin, elsewhere).expect(404);
    });

    it('writes under the authenticated agent only and blocks writes in a suspended team', async () => {
      await save({ ...report(), agentId: other }).expect(400);
      await db.query(
        `UPDATE partner_organizations SET status='SUSPENDED' WHERE id=$1`,
        [org],
      );
      await save().expect(403);
      await list().expect(200);
    });

    it('opens reading to the marketing manager and keeps revision history to Zwanga admins', () => {
      expect(
        Reflect.getMetadata(ROLES_KEY, AdminFieldReportsController),
      ).toEqual([UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETING_MANAGER]);
      expect(
        Reflect.getMetadata(ROLES_KEY, AdminFieldReportsController.prototype.revisions),
      ).toEqual([UserRole.ADMIN, UserRole.SUPER_ADMIN]);
    });

    it('searches agent names server-side and paginates with the same filters and total', async () => {
      await db.query('UPDATE users SET "firstName"=$1,"lastName"=$2 WHERE id=$3', ['Grâce', 'Mbala', agent]);
      await db.query('UPDATE users SET "firstName"=$1,"lastName"=$2 WHERE id=$3', ['Paul', 'Test', other]);
      await save().expect(201);
      await save(report({ reportDate: yesterday })).expect(201);
      await save(report(), other).expect(201);
      const first = (await adminList().query({ search: 'mbala Grâce', limit: 1, page: 1 }).expect(200)).body;
      const second = (await adminList().query({ search: 'mbala Grâce', limit: 1, page: 2 }).expect(200)).body;
      expect(first.total).toBe(2); expect(second.total).toBe(2);
      expect(first.items[0].id).not.toBe(second.items[0].id);
      expect(first.items[0].agentName).toBe('Grâce Mbala');
      expect((await adminList().query({ search: '%' }).expect(200)).body.total).toBe(0);
      expect((await adminList().query({ search: "' OR 1=1 --" }).expect(200)).body.total).toBe(0);
      await adminList().query({ createdFrom: '2026-02-30' }).expect(400);
      await adminList().query({ createdFrom: today, createdTo: yesterday }).expect(400);
      await adminList().query({ limit: 101 }).expect(400);
    });

    it('filters creation dates at Kinshasa midnight, independently of reportDate and modifications', async () => {
      const a = (await save().expect(201)).body;
      const b = (await save(report(), other).expect(201)).body;
      await db.query('UPDATE partner_field_daily_reports SET "createdAt"=$1,"updatedAt"=$1 WHERE id=$2', ['2026-12-08T23:00:00Z', a.id]);
      await db.query('UPDATE partner_field_daily_reports SET "createdAt"=$1,"updatedAt"=$1 WHERE id=$2', ['2026-12-09T23:00:00Z', b.id]);
      const result = (await adminList().query({ createdFrom: '2026-12-09', createdTo: '2026-12-09' }).expect(200)).body;
      expect(result.total).toBe(1); expect(result.items[0].id).toBe(a.id);
      const modified = (await adminList().query({ filter: 'modified' }).expect(200)).body;
      expect(modified.total).toBe(0);
      await save(report({ summary: 'Nouvelle version, après la visite terrain.' })).expect(201);
      expect((await adminList().query({ filter: 'modified' }).expect(200)).body.total).toBe(1);
    });

    it('downloads a real PDF only for admins and only inside the requested organization', async () => {
      const saved = (await save().expect(201)).body;
      const route = `/partners/admin/organizations/${org}/field/reports/${saved.id}/pdf`;
      await http().get(route).expect(401);
      await http().get(route).set('x-test-user', agent).expect(403);
      const pdf = await http().get(route).set('x-test-user', admin).expect(200).expect('Content-Type', /application\/pdf/);
      expect(Buffer.from(pdf.body).subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.headers['cache-control']).toBe('private, no-store');
      expect(pdf.headers['content-disposition']).toContain(`${saved.id}.pdf`);
      const elsewhere = randomUUID();
      await db.query('INSERT INTO partner_organizations(id) VALUES($1)', [elsewhere]);
      await http().get(`/partners/admin/organizations/${elsewhere}/field/reports/${saved.id}/pdf`).set('x-test-user', admin).expect(404);
      await http().get(`/partners/admin/organizations/${org}/field/reports/${randomUUID()}/pdf`).set('x-test-user', admin).expect(404);
    });

    it('migrates existing reports into version 1 and rolls back', async () => {
      await migrate('down');
      try {
        await db.query(
          `INSERT INTO partner_field_daily_reports("organizationId","agentId","reportDate","contactsCount",zone,summary,"createdAt","updatedAt")
        VALUES($1,$2,$3,3,'Gombe','Rapport ancien modifié avant l’historique.',now()-interval '2 hours',now()-interval '1 hour')`,
          [org, agent, yesterday],
        );
        await migrate('up');
      } catch (error) {
        await migrate('up').catch(() => undefined);
        throw error;
      }
      const [legacy] = (await adminList().expect(200)).body.items;
      expect(legacy).toMatchObject({
        revisionCount: 1,
        contactsCount: 3,
        modifiedAt: expect.any(String),
      });
      const history = (await revisions(legacy.id).expect(200)).body.items;
      expect(history).toEqual([
        expect.objectContaining({
          revision: 1,
          contactsCount: 3,
          summary: 'Rapport ancien modifié avant l’historique.',
        }),
      ]);
      expect(new Date(history[0].createdAt).toISOString()).toBe(
        new Date(legacy.updatedAt).toISOString(),
      );
    });
  },
);
