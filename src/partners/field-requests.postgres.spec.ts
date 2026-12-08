import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { FieldCardsAndRequests1780000158000 } from '../database/migrations/1780000158000-FieldCardsAndRequests';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ReferralsService } from '../referrals/referrals.service';
import { User } from '../users/entities/user.entity';
import { PartnersService } from './partners.service';
import { AdminFieldRequestsController, FieldRequestsController } from './field-requests.controller';
import { FieldRequestsService } from './field-requests.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('agent requests: real HTTP, PostgreSQL and referral attribution', () => {
  const pg = new IsolatedPostgres(bin!);
  let db: DataSource, app: INestApplication;
  let org: string, agent: string, other: string, target: string, admin: string, outsider: string;
  const notifications = { sendNotification: jest.fn() };
  beforeAll(async () => {
    db = await pg.start();
    db.setOptions({ entities: typeOrmEntities });
    await (db as any).buildMetadatas();
    await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text DEFAULT 'Agent',"lastName" text DEFAULT 'Terrain',"fcmToken" text,
        role text DEFAULT 'passenger',status text DEFAULT 'active',"isActive" boolean DEFAULT true,"createdAt" timestamptz DEFAULT now());
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,"displayName" text,status text DEFAULT 'ACTIVE',"partnerTypes" jsonb DEFAULT '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]');
      CREATE TABLE partner_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"organizationId" uuid,"userId" uuid,role text,status text DEFAULT 'ACTIVE',"createdAt" timestamp DEFAULT now());
      CREATE TABLE referral_profiles(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),"userId" uuid UNIQUE REFERENCES users(id),code varchar(16) UNIQUE,"linkToken" varchar(64) UNIQUE,
        "shareLinkUrl" varchar(500),"shareLinkGeneratedAt" timestamp,"referredByUserId" uuid REFERENCES users(id),"referredAt" timestamp,"attributionProvider" varchar(30),
        "attributionLinkToken" varchar(64),"attributionReferringLink" varchar(500),"attributionCapturedAt" timestamp,"attributionAdminId" uuid,"attributionAdminReason" varchar(300),
        "qualifiedAt" timestamp,"rewardWindowEndsAt" timestamp,"createdAt" timestamp DEFAULT now(),"updatedAt" timestamp DEFAULT now());
      CREATE TABLE referral_accounts(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),"userId" uuid UNIQUE REFERENCES users(id),"pendingTokens" numeric(14,2) DEFAULT 0,"availableTokens" numeric(14,2) DEFAULT 0,
        "reservedTokens" numeric(14,2) DEFAULT 0,"withdrawnTokens" numeric(14,2) DEFAULT 0,currency varchar DEFAULT 'PTS',"createdAt" timestamp DEFAULT now(),"updatedAt" timestamp DEFAULT now());`);
    const runner = db.createQueryRunner();
    try { await new FieldCardsAndRequests1780000158000().up(runner); } finally { await runner.release(); }
    const members = { findOne: async ({ where }) => (await db.query(`SELECT m.*,to_jsonb(o) AS organization FROM partner_members m JOIN partner_organizations o ON o.id=m."organizationId" WHERE m."organizationId"=$1 AND m."userId"=$2 AND m.status=$3`, [where.organizationId, where.userId, where.status]))[0] };
    const partners = new PartnersService({} as any, members as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const referrals = new ReferralsService({} as any, {} as any, {} as any, {} as any, {} as any, db.getRepository(User), {} as any, {} as any, db, { get: jest.fn() } as any, {} as any, {} as any, notifications as any);
    const mod = await Test.createTestingModule({ controllers: [FieldRequestsController, AdminFieldRequestsController], providers: [{ provide: FieldRequestsService, useValue: new FieldRequestsService(db, partners, referrals) }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate(ctx) { const r = ctx.switchToHttp().getRequest(); if (!r.headers['x-test-user']) throw new UnauthorizedException(); r.user = { userId: r.headers['x-test-user'], role: r.headers['x-test-user'] === admin ? 'admin' : 'passenger' }; return true; } }).compile();
    app = mod.createNestApplication(); app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })); await app.init();
  }, 90000);
  afterAll(async () => { if (app) await app.close(); await pg.stop(); }, 40000);
  beforeEach(async () => {
    await db.query('TRUNCATE users,partner_organizations,partner_members,partner_field_requests,referral_profiles,referral_accounts CASCADE');
    [org, agent, other, target, admin, outsider] = Array.from({ length: 6 }, () => randomUUID());
    for (const id of [agent, other, target, admin, outsider]) await db.query('INSERT INTO users(id,role) VALUES($1,$2)', [id, id === admin ? 'admin' : 'passenger']);
    await db.query(`UPDATE users SET "firstName"='Junior',"lastName"='Kabeya Mbuyi' WHERE id=$1`, [target]);
    await db.query(`INSERT INTO partner_organizations(id,"displayName") VALUES($1,'Équipe test')`, [org]);
    for (const id of [agent, other]) await db.query(`INSERT INTO partner_members("organizationId","userId",role) VALUES($1,$2,'FIELD_AGENT')`, [org, id]);
    notifications.sendNotification.mockClear();
  });
  const base = () => `/partners/organizations/${org}/field`;
  const create = (who = agent, kind = 'REFERRAL_CLAIM', targetUserId: string | null = target) => request(app.getHttpServer()).post(`${base()}/requests`).set('x-test-user', who).send({ kind, message: 'J’ai accompagné cette personne lors de son inscription.', ...(targetUserId ? { targetUserId } : {}) });
  const decide = (id: string, status = 'APPROVED', who = admin) => request(app.getHttpServer()).put(`/partners/admin/organizations/${org}/field/requests/${id}`).set('x-test-user', who).send({ status, note: 'Informations vérifiées auprès de la personne.' });
  const candidate = (who = agent, search = 'kabeya mbuyi', page = 1) => request(app.getHttpServer()).get(`${base()}/referral-candidates`).query({ search, page }).set('x-test-user', who);

  it('searches full names with two words, protects access and hides contacts', async () => {
    const { body } = await candidate().expect(200);
    expect(body.items).toEqual([{ userId: target, firstName: 'Junior', lastName: 'Kabeya Mbuyi', createdAt: expect.any(String) }]);
    await candidate(agent, 'Kabeya').expect(400);
    await candidate(outsider).expect(403);
    await candidate(agent, '% _').expect(400);
    await request(app.getHttpServer()).get(`${base()}/referral-candidates`).query({ search: 'Kabeya Mbuyi' }).expect(401);
    await db.query(`INSERT INTO referral_profiles("userId","referredByUserId") VALUES($1,$2)`, [target, other]);
    expect((await candidate().expect(200)).body.items).toHaveLength(0);
    await create().expect(409);
  });

  it('paginates candidates and rejects forged actor, kind and target input', async () => {
    for (let i = 0; i < 24; i++) await db.query(`INSERT INTO users(id,"firstName","lastName") VALUES($1,'Junior','Kabeya Mbuyi')`, [randomUUID()]);
    const first = (await candidate().expect(200)).body, second = (await candidate(agent, 'kabeya mbuyi', 2).expect(200)).body;
    expect(first.items).toHaveLength(20); expect(first.hasMore).toBe(true); expect(second.items).toHaveLength(5); expect(second.hasMore).toBe(false);
    await create(agent, 'REFERRAL_CLAIM', agent).expect(400);
    await create(agent, 'CARD_CHANGE', target).expect(400);
    await request(app.getHttpServer()).post(`${base()}/requests`).set('x-test-user', agent).send({ kind: 'REFERRAL_CLAIM', targetUserId: target, agentId: other, message: 'Motif de rattachement valable.' }).expect(400);
  });

  it('deduplicates concurrent claims and shows only the current agent requests', async () => {
    const [a, b] = await Promise.all([create().expect(201), create().expect(201)]);
    expect(a.body.id).toBe(b.body.id);
    const mine = await request(app.getHttpServer()).get(`${base()}/requests`).set('x-test-user', agent).expect(200);
    expect(mine.body.items).toHaveLength(1);
    expect((await request(app.getHttpServer()).get(`${base()}/requests`).set('x-test-user', other).expect(200)).body.items).toHaveLength(0);
    await decide(a.body.id, 'APPROVED', agent).expect(403);
    expect(await db.query('SELECT * FROM referral_profiles')).toHaveLength(0);
  });

  it('attaches on admin approval once, with audit and no signup credit', async () => {
    const { body: claim } = await create().expect(201);
    await Promise.all([decide(claim.id).expect(200), decide(claim.id).expect(200)]);
    const [profile] = await db.query('SELECT * FROM referral_profiles WHERE "userId"=$1', [target]);
    expect(profile).toMatchObject({ referredByUserId: agent, attributionAdminId: admin, attributionProvider: 'admin' });
    expect(profile.referredAt).toBeTruthy();
    expect((await db.query('SELECT * FROM referral_accounts'))[0].availableTokens).toBe('0.00');
    expect(notifications.sendNotification).not.toHaveBeenCalled();
    await decide(claim.id, 'REJECTED').expect(409);
  });

  it.each(['FIELD_AGENT', 'FIELD_SUPERVISOR'])('accepts a claim from an active %s with pending_kyc through admin approval', async role => {
    await db.query(`UPDATE users SET status='pending_kyc' WHERE id=$1`, [agent]);
    await db.query('UPDATE partner_members SET role=$2 WHERE "userId"=$1', [agent, role]);
    expect((await candidate().expect(200)).body.items.map(item => item.userId)).toContain(target);
    const claim = (await create().expect(201)).body;
    expect((await create().expect(201)).body.id).toBe(claim.id);
    const history = await request(app.getHttpServer()).get(`${base()}/requests`).set('x-test-user', agent).expect(200);
    expect(history.body.items).toHaveLength(1);
    expect(history.body.items[0]).toMatchObject({ id: claim.id, status: 'PENDING' });
    expect(await db.query('SELECT * FROM referral_profiles WHERE "userId"=$1', [target])).toHaveLength(0);
    await decide(claim.id).expect(200);
    const [profile] = await db.query('SELECT * FROM referral_profiles WHERE "userId"=$1', [target]);
    expect(profile).toMatchObject({ referredByUserId: agent, attributionAdminId: admin });
    expect((await db.query('SELECT status FROM users WHERE id=$1', [agent]))[0].status).toBe('pending_kyc');
    expect(notifications.sendNotification).not.toHaveBeenCalled();
  });

  it.each([
    ['suspended', true], ['inactive', true], ['pending_kyc', false], ['active', false],
  ])('rejects requests and approvals for an agent with status=%s and isActive=%s', async (status, active) => {
    const claim = (await create().expect(201)).body;
    await db.query('UPDATE users SET status=$2,"isActive"=$3 WHERE id=$1', [agent, status, active]);
    await create(agent, 'CARD_CHANGE', null).expect(409);
    await decide(claim.id).expect(409);
    expect((await db.query('SELECT status FROM partner_field_requests WHERE id=$1', [claim.id]))[0].status).toBe('PENDING');
    expect(await db.query('SELECT * FROM referral_profiles')).toHaveLength(0);
  });

  it('keeps team restrictions when the active agent has pending_kyc', async () => {
    const claim = (await create().expect(201)).body;
    await db.query(`UPDATE users SET status='pending_kyc' WHERE id=$1`, [agent]);
    await db.query(`UPDATE partner_organizations SET status='SUSPENDED' WHERE id=$1`, [org]);
    await create(agent, 'CARD_CHANGE', null).expect(403);
    await decide(claim.id).expect(409);
    expect(await db.query('SELECT * FROM referral_profiles')).toHaveLength(0);
  });

  it('arbitrates two agents claiming the same user without overwriting attribution', async () => {
    const a = (await create().expect(201)).body, b = (await create(other).expect(201)).body;
    const responses = await Promise.all([decide(a.id), decide(b.id)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 400]);
    const rows = await db.query('SELECT status FROM partner_field_requests');
    expect(rows.map(r => r.status).sort()).toEqual(['APPROVED', 'PENDING']);
    expect(await db.query('SELECT * FROM referral_profiles WHERE "userId"=$1', [target])).toHaveLength(1);
  });

  it('rolls back attribution if recording the decision fails', async () => {
    const claim = (await create().expect(201)).body;
    await db.query(`CREATE FUNCTION reject_decision() RETURNS trigger AS $$ BEGIN IF NEW.status='APPROVED' THEN RAISE EXCEPTION 'audit unavailable'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_decision BEFORE UPDATE ON partner_field_requests FOR EACH ROW EXECUTE FUNCTION reject_decision()`);
    try {
      await decide(claim.id).expect(500);
      expect(await db.query('SELECT * FROM referral_profiles')).toHaveLength(0);
      expect(await db.query('SELECT * FROM referral_accounts')).toHaveLength(0);
      expect((await db.query('SELECT status FROM partner_field_requests'))[0].status).toBe('PENDING');
    } finally { await db.query('DROP TRIGGER reject_decision ON partner_field_requests; DROP FUNCTION reject_decision()'); }
  });

  it('rejects cycles and approvals after removal, while allowing a documented refusal', async () => {
    const claim = (await create().expect(201)).body;
    await db.query(`INSERT INTO referral_profiles("userId","referredByUserId") VALUES($1,$2)`, [agent, target]);
    await decide(claim.id).expect(400);
    await db.query(`UPDATE partner_members SET status='REMOVED' WHERE "userId"=$1`, [agent]);
    await decide(claim.id).expect(409);
    await decide(claim.id, 'REJECTED').expect(200);
    expect(await db.query('SELECT * FROM referral_profiles WHERE "userId"=$1', [target])).toHaveLength(0);
  });

  it('requires an actual admin card save after a correction request', async () => {
    await db.query(`UPDATE users SET status='pending_kyc' WHERE id=$1`, [agent]);
    const claim = (await create(agent, 'CARD_CHANGE', null).expect(201)).body;
    await decide(claim.id).expect(409);
    await db.query('UPDATE partner_members SET "cardUpdatedAt"=now(),"cardUpdatedBy"=$2 WHERE "userId"=$1', [agent, admin]);
    await decide(claim.id).expect(200);
    expect((await request(app.getHttpServer()).get(`${base()}/requests?kind=CARD_CHANGE`).set('x-test-user', agent).expect(200)).body.items[0].reviewNote).toBeTruthy();
  });
});
