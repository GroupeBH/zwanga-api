import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { FieldPerformanceBonuses1780000160000 } from '../database/migrations/1780000160000-FieldPerformanceBonuses';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ReferralsService } from '../referrals/referrals.service';
import { User } from '../users/entities/user.entity';
import { PartnersService } from './partners.service';
import { AdminFieldPerformanceController, FieldPerformanceController } from './field-performance.controller';
import { FieldPerformanceService } from './field-performance.service';
import { fieldMonth, fieldPeriod, shiftFieldMonth } from './field-performance-period';
import { FinanceOtpService } from '../otp/finance-otp.service';
import { FIELD_BONUS_MAX_TOKENS } from './field-bonus.policy';

describe('field calendar', () => {
  it('uses Kinshasa midnight and caps the current month at now', () => {
    const now = new Date('2026-12-31T23:10:00Z');
    expect(fieldMonth(now)).toBe('2027-01');
    expect(fieldPeriod('2027-01', now)).toMatchObject({ start: '2026-12-31T23:00:00.000Z', end: '2027-01-31T23:00:00.000Z', cutoff: now.toISOString() });
    expect(fieldPeriod('2026-12', now).cutoff).toBe('2026-12-31T23:00:00.000Z');
    expect(() => fieldPeriod('2027-02', now)).toThrow();
    expect(() => fieldPeriod('2026-13', now)).toThrow();
  });
});

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('field performance: HTTP, PostgreSQL and real wallet ledger', () => {
  const pg = new IsolatedPostgres(bin!);
  let db: DataSource, app: INestApplication;
  let org: string, org2: string, agent: string, other: string, admin: string, outsider: string;
  const month = shiftFieldMonth(fieldMonth(), -1), window = fieldPeriod(month);
  const at = (days: number) => new Date(new Date(window.start).getTime() + days * 86400000).toISOString();
  const notifications = { sendNotification: jest.fn() };
  beforeAll(async () => {
    db = await pg.start(); db.setOptions({ entities: typeOrmEntities }); await (db as any).buildMetadatas();
    await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text DEFAULT 'Agent',"lastName" text DEFAULT 'Terrain',role text DEFAULT 'passenger',status text DEFAULT 'active',"isActive" boolean DEFAULT true,"passwordChangeRequired" boolean DEFAULT false,"createdAt" timestamp DEFAULT now());
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,"displayName" text,status text DEFAULT 'ACTIVE',"partnerTypes" jsonb DEFAULT '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]');
      CREATE TABLE partner_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"organizationId" uuid,"userId" uuid,role text,status text DEFAULT 'ACTIVE',"createdAt" timestamp);
      CREATE TABLE referral_profiles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid UNIQUE,"referredByUserId" uuid,"referredAt" timestamp,"createdAt" timestamp DEFAULT now());
      CREATE TABLE trips(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"driverId" uuid,status text,"completedAt" timestamp);
      CREATE TABLE referral_rewards(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"referrerUserId" uuid,"referredUserId" uuid,"rewardTokens" numeric(14,2),"rewardAmount" numeric(14,2),"sourceCurrency" text,status text,"createdAt" timestamp);
      CREATE TABLE partner_field_daily_reports("agentId" uuid,"organizationId" uuid,"reportDate" date,"contactsCount" int);
      CREATE TABLE referral_accounts(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),"userId" uuid UNIQUE REFERENCES users(id),"pendingTokens" numeric(14,2) DEFAULT 0,"availableTokens" numeric(14,2) DEFAULT 0,"reservedTokens" numeric(14,2) DEFAULT 0,"withdrawnTokens" numeric(14,2) DEFAULT 0,currency varchar DEFAULT 'PTS',"createdAt" timestamp DEFAULT now(),"updatedAt" timestamp DEFAULT now());
      CREATE TABLE referral_ledger_entries(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),"accountId" uuid REFERENCES referral_accounts(id),"userId" uuid,type varchar(40),bucket varchar(20),"amountTokens" numeric(14,2),"balanceAfter" numeric(14,2) NOT NULL,"rewardId" uuid,"withdrawalId" uuid,"paymentTransactionId" uuid,"sourceType" varchar(40),"sourceEntityId" uuid,description varchar(500),"createdAt" timestamp DEFAULT now());`);
    const runner = db.createQueryRunner();
    try { await new FieldPerformanceBonuses1780000160000().up(runner); } finally { await runner.release(); }
    const members = { findOne: async ({ where }) => (await db.query(`SELECT m.*,to_jsonb(o) AS organization FROM partner_members m JOIN partner_organizations o ON o.id=m."organizationId" WHERE m."organizationId"=$1 AND m."userId"=$2 AND m.status=$3`, [where.organizationId, where.userId, where.status]))[0] };
    const partners = new PartnersService({} as any, members as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const referrals = new ReferralsService({} as any, {} as any, {} as any, {} as any, {} as any, db.getRepository(User), {} as any, {} as any, db, { get: jest.fn() } as any, {} as any, {} as any, notifications as any);
    // OTP binding and replay are exercised with real guards in finance-otp.spec.ts.
    const mod = await Test.createTestingModule({ controllers: [FieldPerformanceController, AdminFieldPerformanceController], providers: [{ provide: FieldPerformanceService, useValue: new FieldPerformanceService(db, partners, referrals) }, { provide: FinanceOtpService, useValue: { verify: jest.fn() } }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate(ctx) { const r = ctx.switchToHttp().getRequest(); if (!r.headers['x-test-user']) throw new UnauthorizedException(); r.user = { userId: r.headers['x-test-user'], role: r.headers['x-test-role'] ?? (r.headers['x-test-user'] === admin ? 'super_admin' : 'passenger') }; return true; } }).compile();
    app = mod.createNestApplication(); app.useLogger(false); app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })); await app.init();
  }, 90000);
  afterAll(async () => { if (app) await app.close(); await pg.stop(); }, 40000);
  beforeEach(async () => {
    await db.query('TRUNCATE users,partner_organizations,partner_members,referral_profiles,trips,referral_rewards,partner_field_daily_reports,referral_accounts,referral_ledger_entries,partner_field_bonuses CASCADE');
    [org, org2, agent, other, admin, outsider] = Array.from({ length: 6 }, () => randomUUID());
    for (const id of [agent, other, admin, outsider]) await db.query('INSERT INTO users(id,role,"createdAt") VALUES($1,$2,$3)', [id, id === admin ? 'super_admin' : 'passenger', at(-40)]);
    for (const id of [org, org2]) await db.query(`INSERT INTO partner_organizations(id,"displayName") VALUES($1,'Équipe test')`, [id]);
    for (const [user, team] of [[agent, org], [other, org2]]) await db.query(`INSERT INTO partner_members("organizationId","userId",role,"createdAt") VALUES($1,$2,'FIELD_AGENT',$3)`, [team, user, at(-40)]);
    notifications.sendNotification.mockClear();
  });
  const base = '/partners/admin/field/performance';
  const mine = (period = month, who = agent, page = 1) => request(app.getHttpServer()).get(`/partners/organizations/${org}/field/performance`).query({ period, page }).set('x-test-user', who);
  const ranking = (period = month, page = 1, who = admin) => request(app.getHttpServer()).get(base).query({ period, page }).set('x-test-user', who);
  const award = (overrides = {}, who = admin) => request(app.getHttpServer()).post(`${base}/bonus`).set('x-test-user', who).send({ period: month, userId: agent, amountTokens: 12.34, note: 'Meilleur recrutement du mois.', ...overrides });
  async function driver(owner: string, days = 2, trips = false) {
    const id = randomUUID();
    await db.query(`INSERT INTO users(id,role,"createdAt") VALUES($1,'driver',$2)`, [id, at(days)]);
    await db.query('INSERT INTO referral_profiles("userId","referredByUserId","referredAt") VALUES($1,$2,$3)', [id, owner, at(days)]);
    if (trips) await db.query(`INSERT INTO trips("driverId",status,"completedAt") VALUES($1,'completed',$2)`, [id, at(days + 1)]);
    return id;
  }
  async function reward(owner: string, target: string, time: string, tokens: number, status = 'available', currency = 'CDF') {
    await db.query('INSERT INTO referral_rewards("referrerUserId","referredUserId","createdAt","rewardTokens","rewardAmount",status,"sourceCurrency") VALUES($1,$2,$3,$4,$5,$6,$7)', [owner, target, time, tokens, tokens * 100, status, currency]);
  }

  it('uses actual monthly commissions, separate currencies, pending/reversed and month boundaries, never wallet balance', async () => {
    const d = await driver(agent);
    await reward(agent, d, window.start, 0.1);
    await reward(agent, d, at(3), 0.2, 'pending', 'USD');
    await reward(agent, d, at(4), 8, 'reversed');
    await reward(agent, d, at(-1), 30);
    await reward(agent, d, window.end, 90);
    await reward(other, d, at(2), 999);
    await db.query('INSERT INTO referral_accounts("userId","availableTokens") VALUES($1,888)', [agent]);
    const { body } = await mine().expect(200);
    expect(body.earnings).toEqual({ earnedTokens: 0.3, pendingTokens: 0.2, releasedTokens: 0.1, reversedTokens: 8, rewardCount: 2, amounts: [{ currency: 'CDF', amount: 10 }, { currency: 'USD', amount: 20 }] });
    expect(body.history).toHaveLength(12);
    expect(body.history.find(m => m.period === shiftFieldMonth(month, -1)).earnedTokens).toBe(30);
    expect(body.history[0].earnedTokens).toBe(0);
    // Financial history survives a driver's account suspension.
    await db.query('UPDATE users SET "isActive"=false WHERE id=$1', [d]);
    expect((await mine().expect(200)).body.earnings.earnedTokens).toBe(0.3);
  });

  it('ranks registered drivers globally and deduplicates multiple team memberships', async () => {
    await driver(agent); await driver(agent, 3); await driver(other, 1, true);
    await db.query(`INSERT INTO partner_members("organizationId","userId",role,"createdAt") VALUES($1,$2,'FIELD_SUPERVISOR',$3)`, [org2, agent, at(-10)]);
    await db.query(`UPDATE users SET status='pending_kyc' WHERE id=$1`, [agent]);
    const { body } = await mine().expect(200);
    expect(body.ranking.total).toBe(2);
    expect(body.ranking.me).toMatchObject({ rank: 1, registered: 2, activeDrivers: 0, isMe: true });
    expect(body.ranking.items[1]).toMatchObject({ rank: 2, registered: 1, activeDrivers: 1, isMe: false });
    expect(body.ranking.items[1]).not.toHaveProperty('userId');
    expect(body.ranking.items[1]).not.toHaveProperty('earnings');
  });

  it('breaks ties with completed-trip drivers then the earliest reached score', async () => {
    await driver(agent, 1); const d = await driver(other, 3, true);
    expect((await ranking().expect(200)).body.winner.userId).toBe(other);
    await db.query('DELETE FROM trips WHERE "driverId"=$1', [d]);
    expect((await ranking().expect(200)).body.winner.userId).toBe(agent);
  });

  it('excludes non-drivers, disabled drivers, future registrations and inactive teams', async () => {
    const passenger = await driver(agent), disabled = await driver(agent), future = await driver(agent);
    await db.query(`UPDATE users SET role='passenger' WHERE id=$1`, [passenger]);
    await db.query('UPDATE users SET "isActive"=false WHERE id=$1', [disabled]);
    await db.query('UPDATE users SET "createdAt"=$2 WHERE id=$1', [future, window.end]);
    await driver(other); await db.query(`UPDATE partner_organizations SET status='SUSPENDED' WHERE id=$1`, [org2]);
    const { body } = await ranking().expect(200);
    expect(body.total).toBe(1); expect(body.winner).toBeNull(); expect(body.items[0].rank).toBeNull();
    await award().expect(409);
  });

  it('caps current-month earnings and registrations at the time of reading', async () => {
    const d = await driver(agent), future = new Date(Date.now() + 86400000).toISOString();
    await db.query('UPDATE users SET "createdAt"=$2 WHERE id=$1', [d, future]);
    await reward(agent, d, future, 70);
    const { body } = await mine(fieldMonth()).expect(200);
    expect(body.earnings.earnedTokens).toBe(0); expect(body.stats.registeredDrivers).toBe(0);
  });

  it('paginates all agents, keeps own rank, and does not expose another agent financial data', async () => {
    await driver(agent);
    for (let i = 0; i < 21; i++) {
      const id = randomUUID(); await db.query('INSERT INTO users(id) VALUES($1)', [id]);
      await db.query(`INSERT INTO partner_members("organizationId","userId",role,"createdAt") VALUES($1,$2,'FIELD_AGENT',$3)`, [org2, id, at(-3)]);
    }
    expect((await mine().expect(200)).body.ranking.items).toHaveLength(20);
    const { body } = await mine(month, agent, 2).expect(200);
    expect(body.ranking.items).toHaveLength(3); expect(body.ranking.hasMore).toBe(false); expect(body.ranking.me.rank).toBe(1);
    await mine(month, outsider).expect(403); await ranking(month, 1, agent).expect(403); await award({}, agent).expect(403);
    await request(app.getHttpServer()).get(base).expect(401);
    await request(app.getHttpServer()).get(`/partners/organizations/${org}/field/performance`).set('x-test-user', agent).query({ userId: other }).expect(400);
  });

  it('validates period and amounts, forbids a current-month or non-winner award', async () => {
    await driver(agent);
    await mine('2026-13').expect(400); await mine(shiftFieldMonth(fieldMonth(), 1)).expect(400); await mine(month, agent, 0).expect(400);
    await mine('2000-01').expect(200);
    await award({ period: fieldMonth() }).expect(400); await award({ userId: other }).expect(409);
    await award({ period: shiftFieldMonth(fieldMonth(), -2) }).expect(400);
    for (const amountTokens of [0, -1, 0.001, '12', FIELD_BONUS_MAX_TOKENS + 0.01, 50000]) await award({ amountTokens }).expect(400);
    await award({ note: '          ' }).expect(400);
    expect(await db.query('SELECT * FROM referral_ledger_entries')).toHaveLength(0);
  });

  it('credits exactly once under concurrent awards and retries, with an immutable winner and auditable ledger', async () => {
    await driver(agent);
    await db.query('INSERT INTO referral_accounts("userId","availableTokens") VALUES($1,0.10)', [agent]);
    const [a,b] = await Promise.all([award().expect(201), award().expect(201)]);
    expect(a.body.id).toBe(b.body.id);
    expect((await award().expect(201)).body.id).toBe(a.body.id);
    await award({ amountTokens: 99 }).expect(409);
    expect((await db.query('SELECT "availableTokens" FROM referral_accounts WHERE "userId"=$1', [agent]))[0].availableTokens).toBe('12.44');
    expect(await db.query('SELECT type,"amountTokens","balanceAfter","sourceEntityId" FROM referral_ledger_entries')).toEqual([{ type: 'field_performance_bonus', amountTokens: '12.34', balanceAfter: '12.44', sourceEntityId: a.body.id }]);
    const { body } = await mine().expect(200);
    expect(body.bonus.tokens).toBe(12.34); expect(body.monthlyWinner.isMe).toBe(true);
    expect(body.history.at(-1).bonusTokens).toBe(12.34); expect(body.earnings.earnedTokens).toBe(0);
    await driver(other); await driver(other, 3);
    expect((await ranking().expect(200)).body.winner.userId).toBe(other);
    expect((await mine().expect(200)).body.monthlyWinner.isMe).toBe(true);
    await award({ userId: other }).expect(409);
    expect(notifications.sendNotification).not.toHaveBeenCalled();
  });
  it('shows the marketing manager the ranking and the winner but never a bonus amount or award', async () => {
    await driver(agent);
    await award().expect(201);
    const asManager = (call: request.Test) => call.set('x-test-role', 'marketing_manager');
    const { body } = await asManager(ranking(month, 1, outsider)).expect(200);
    expect(body.winner.userId).toBe(agent);
    expect(body.items[0]).toMatchObject({ userId: agent, registered: 1 });
    expect(body.bonus).toEqual({ period: month, userId: agent, winnerName: expect.any(String), createdAt: expect.any(String) });
    expect(JSON.stringify(body)).not.toMatch(/amountTokens|12\.34|note|issuedBy/);
    expect((await ranking().expect(200)).body.bonus.amountTokens).toBe('12.34');
    await asManager(award({}, outsider)).expect(403);
    await request(app.getHttpServer()).get(base).set('x-test-user', outsider).expect(403);
  });
  it('refuses a demoted administrator even with stale HTTP credentials', async () => {
    await driver(agent);
    await db.query("UPDATE users SET role='admin' WHERE id=$1", [admin]);
    await award().expect(403);
    expect(await db.query('SELECT * FROM partner_field_bonuses')).toHaveLength(0);
    expect(await db.query('SELECT * FROM referral_ledger_entries')).toHaveLength(0);
  });
  it('accepts the monetary ceiling and never credits above it', async () => {
    await driver(agent);
    await award({ amountTokens: FIELD_BONUS_MAX_TOKENS }).expect(201);
    const [account] = await db.query('SELECT "availableTokens" FROM referral_accounts WHERE "userId"=$1', [agent]);
    expect(Number(account.availableTokens)).toBe(FIELD_BONUS_MAX_TOKENS);
    await award({ amountTokens: FIELD_BONUS_MAX_TOKENS + 0.01 }).expect(400);
  });

  it('rolls back the award and wallet when ledger insertion fails', async () => {
    await driver(agent);
    await db.query(`ALTER TABLE referral_ledger_entries ADD CONSTRAINT test_reject_bonus CHECK(type<>'field_performance_bonus')`);
    try {
      await award().expect(500);
      expect(await db.query('SELECT * FROM partner_field_bonuses')).toHaveLength(0);
      expect(await db.query('SELECT * FROM referral_accounts')).toHaveLength(0);
    } finally { await db.query('ALTER TABLE referral_ledger_entries DROP CONSTRAINT test_reject_bonus'); }
    await award().expect(201);
    expect(await db.query('SELECT * FROM referral_ledger_entries')).toHaveLength(1);
  });
});
