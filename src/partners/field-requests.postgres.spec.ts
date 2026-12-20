jest.mock('web-push', () => ({sendNotification:jest.fn(),generateVAPIDKeys:()=>{const ec=require('node:crypto').createECDH('prime256v1');ec.generateKeys();return {publicKey:ec.getPublicKey().toString('base64url'),privateKey:ec.getPrivateKey().toString('base64url')};}}));
import { randomUUID, createECDH, randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import * as webPush from 'web-push';
import { AdminWebPushService, validatePushEndpoint } from '../notifications/admin-web-push.service';
import { AdminWebPushController } from '../notifications/admin-web-push.controller';
import { AdminWebPush1780000163000 } from '../database/migrations/1780000163000-AdminWebPush';
import { fieldRequestPushAllowed } from './field-request-notifications';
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
import { AdminFieldRequestsInboxController, AdminFieldRequestsController, FieldRequestsController } from './field-requests.controller';
import { FieldRequestsService } from './field-requests.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('agent requests: real HTTP, PostgreSQL and referral attribution', () => {
  const pg = new IsolatedPostgres(bin!);
  let db: DataSource, app: INestApplication, push: AdminWebPushService;
  const send = jest.spyOn(webPush, 'sendNotification');
  const subscription = () => { const ec=createECDH('prime256v1');ec.generateKeys();return {endpoint:'https://fcm.googleapis.com/fcm/send/'+randomUUID(),keys:{p256dh:ec.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}}; };
  let org: string, agent: string, other: string, target: string, admin: string, outsider: string;
  const notifications = { sendNotification: jest.fn() };
  beforeAll(async () => {
    db = await pg.start();
    db.setOptions({ entities: typeOrmEntities });
    await (db as any).buildMetadatas();
    await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text DEFAULT 'Agent',"lastName" text DEFAULT 'Terrain',"fcmToken" text,
        role text DEFAULT 'passenger',status text DEFAULT 'active',"isActive" boolean DEFAULT true,"createdAt" timestamptz DEFAULT now());
      CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"eventKey" text UNIQUE,"userId" uuid REFERENCES users(id),"fcmToken" text,title text,body text,data jsonb,status text,"isAutomatic" boolean,"isRead" boolean DEFAULT false,"isActive" boolean DEFAULT true,"createdAt" timestamp DEFAULT now());
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,"displayName" text,status text DEFAULT 'ACTIVE',"partnerTypes" jsonb DEFAULT '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]');
      CREATE TABLE partner_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"organizationId" uuid,"userId" uuid,role text,status text DEFAULT 'ACTIVE',"createdAt" timestamp DEFAULT now());
      CREATE TABLE referral_profiles(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),"userId" uuid UNIQUE REFERENCES users(id),code varchar(16) UNIQUE,"linkToken" varchar(64) UNIQUE,
        "shareLinkUrl" varchar(500),"shareLinkGeneratedAt" timestamp,"referredByUserId" uuid REFERENCES users(id),"referredAt" timestamp,"attributionProvider" varchar(30),
        "attributionLinkToken" varchar(64),"attributionReferringLink" varchar(500),"attributionCapturedAt" timestamp,"attributionAdminId" uuid,"attributionAdminReason" varchar(300),
        "qualifiedAt" timestamp,"rewardWindowEndsAt" timestamp,"createdAt" timestamp DEFAULT now(),"updatedAt" timestamp DEFAULT now());
      CREATE TABLE referral_accounts(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),"userId" uuid UNIQUE REFERENCES users(id),"pendingTokens" numeric(14,2) DEFAULT 0,"availableTokens" numeric(14,2) DEFAULT 0,
        "reservedTokens" numeric(14,2) DEFAULT 0,"withdrawnTokens" numeric(14,2) DEFAULT 0,currency varchar DEFAULT 'PTS',"createdAt" timestamp DEFAULT now(),"updatedAt" timestamp DEFAULT now());`);
    const runner = db.createQueryRunner();
    try { await new FieldCardsAndRequests1780000158000().up(runner); await new AdminWebPush1780000163000().up(runner); } finally { await runner.release(); }
    const members = { findOne: async ({ where }) => (await db.query(`SELECT m.*,to_jsonb(o) AS organization FROM partner_members m JOIN partner_organizations o ON o.id=m."organizationId" WHERE m."organizationId"=$1 AND m."userId"=$2 AND m.status=$3`, [where.organizationId, where.userId, where.status]))[0] };
    const partners = new PartnersService({} as any, members as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const referrals = new ReferralsService({} as any, {} as any, {} as any, {} as any, {} as any, db.getRepository(User), {} as any, {} as any, db, { get: jest.fn() } as any, {} as any, {} as any, notifications as any);
    const vapid=webPush.generateVAPIDKeys();
    push=new AdminWebPushService(db,new ConfigService({ADMIN_WEB_PUSH_PUBLIC_KEY:vapid.publicKey,ADMIN_WEB_PUSH_PRIVATE_KEY:vapid.privateKey,ADMIN_WEB_PUSH_SUBJECT:'mailto:admin@example.test'}));
    const mod = await Test.createTestingModule({ controllers: [FieldRequestsController, AdminFieldRequestsController, AdminFieldRequestsInboxController, AdminWebPushController], providers: [{provide:AdminWebPushService,useValue:push}, { provide: FieldRequestsService, useValue: new FieldRequestsService(db, partners, referrals) }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate(ctx) { const r = ctx.switchToHttp().getRequest(); if (!r.headers['x-test-user']) throw new UnauthorizedException(); r.user = { userId: r.headers['x-test-user'], role: r.headers['x-test-user'] === admin ? 'admin' : 'passenger' }; return true; } }).compile();
    app = mod.createNestApplication({logger:false}); app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })); await app.init();
  }, 90000);
  afterAll(async () => { if (app) await app.close(); await pg.stop(); }, 40000);
  beforeEach(async () => {
    await db.query('TRUNCATE notifications,admin_web_push_subscriptions,admin_web_push_deliveries,users,partner_organizations,partner_members,partner_field_requests,referral_profiles,referral_accounts CASCADE');
    [org, agent, other, target, admin, outsider] = Array.from({ length: 6 }, () => randomUUID());
    for (const id of [agent, other, target, admin, outsider]) await db.query('INSERT INTO users(id,role) VALUES($1,$2)', [id, id === admin ? 'admin' : 'passenger']);
    await db.query(`UPDATE users SET "firstName"='Junior',"lastName"='Kabeya Mbuyi' WHERE id=$1`, [target]);
    await db.query(`INSERT INTO partner_organizations(id,"displayName") VALUES($1,'Équipe test')`, [org]);
    for (const id of [agent, other]) await db.query(`INSERT INTO partner_members("organizationId","userId",role) VALUES($1,$2,'FIELD_AGENT')`, [org, id]);
    notifications.sendNotification.mockClear(); send.mockReset(); send.mockResolvedValue({statusCode:201,body:"",headers:{}});
  });
  const base = () => `/partners/organizations/${org}/field`;
  const create = (who = agent, kind = 'REFERRAL_CLAIM', targetUserId: string | null = target) => request(app.getHttpServer()).post(`${base()}/requests`).set('x-test-user', who).send({ kind, message: 'J’ai accompagné cette personne lors de son inscription.', ...(targetUserId ? { targetUserId } : {}) });
  const decide = (id: string, status = 'APPROVED', who = admin) => request(app.getHttpServer()).put(`/partners/admin/organizations/${org}/field/requests/${id}`).set('x-test-user', who).send({ status, note: 'Informations vérifiées auprès de la personne.' });
  const candidate = (who = agent, search = 'kabeya mbuyi', page = 1) => request(app.getHttpServer()).get(`${base()}/referral-candidates`).query({ search, page }).set('x-test-user', who);

  const inbox=(query={},who=admin)=>request(app.getHttpServer()).get('/partners/admin/field/requests').query(query).set('x-test-user',who);
  it('notifies active admins and super admins once for concurrent claims; no token required',async()=>{
    const superAdmin=randomUUID(),inactive=randomUUID(),marketer=randomUUID();
    await db.query(`INSERT INTO users(id,role,"isActive") VALUES($1,'super_admin',true),($2,'admin',false),($3,'marketer',true)`,[superAdmin,inactive,marketer]);
    const [a,b]=await Promise.all([create().expect(201),create().expect(201)]);
    expect(a.body.id).toBe(b.body.id);
    const rows=await db.query('SELECT * FROM notifications');
    expect(rows.map(n=>n.userId).sort()).toEqual([admin,superAdmin].sort());
    expect(rows.every(n=>n.data.type==='field_request_created'&&n.data.requestId===a.body.id&&n.status==='pending')).toBe(true);
  });
  it('keeps a request and its notification atomic if the notification write fails',async()=>{
    await db.query(`CREATE FUNCTION reject_notification() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'inbox unavailable'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_notification BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION reject_notification()`);
    try { await create().expect(500); expect(await db.query('SELECT * FROM partner_field_requests')).toHaveLength(0); }
    finally {await db.query('DROP TRIGGER reject_notification ON notifications; DROP FUNCTION reject_notification()');}
  });
  it('lists all teams including old requests, filters, paginates, and protects global access',async()=>{
    await request(app.getHttpServer()).get('/partners/admin/field/requests').expect(401);
    await inbox({},agent).expect(403); await inbox({requestId:'bad'}).expect(400);
    const first=(await create().expect(201)).body;
    const secondOrg=randomUUID(),member=randomUUID();
    await db.query(`INSERT INTO partner_organizations(id,"displayName") VALUES($1,'Autre quartier')`,[secondOrg]);
    await db.query(`INSERT INTO partner_members(id,"organizationId","userId",role) VALUES($1,$2,$3,'FIELD_AGENT')`,[member,secondOrg,other]);
    // Pre-existing requests need no notification backfill to be visible.
    for(let i=0;i<22;i++) await db.query(`INSERT INTO partner_field_requests("memberId",kind,"targetUserId",message,status,"reviewedAt","reviewedBy") VALUES($1,'REFERRAL_CLAIM',$2,'Ancienne demande','REJECTED',now(),$3)`,[member,target,admin]);
    const all=(await inbox().expect(200)).body;
    expect(all.total).toBe(23);expect(all.items).toHaveLength(20);expect(all.pendingCount).toBe(1);expect(all.hasMore).toBe(true);
    expect((await inbox({page:2}).expect(200)).body.items).toHaveLength(3);
    expect((await inbox({search:'Autre quartier'}).expect(200)).body.total).toBe(22);
    expect((await inbox({status:'PENDING',kind:'REFERRAL_CLAIM'}).expect(200)).body.items[0]).toMatchObject({id:first.id,organizationId:org});
    await decide(first.id,'REJECTED').expect(200);
    const focused=(await inbox({requestId:first.id}).expect(200)).body.items[0];
    expect(focused).toMatchObject({status:'REJECTED',reviewedBy:admin,reviewerName:'Agent Terrain'});
  });
  it.each(['APPROVED','REJECTED'])('notifies the agent of %s only once',async status=>{
    const claim=(await create().expect(201)).body;
    const decisions=await Promise.all([decide(claim.id,status).expect(200),decide(claim.id,status).expect(200)]);
    expect(decisions.map(r=>r.body.id)).toEqual([claim.id,claim.id]);
    const rows=await db.query(`SELECT * FROM notifications WHERE data->>'type'='field_request_reviewed'`);
    expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({userId:agent,data:{decision:status,requestId:claim.id}});
    expect(await fieldRequestPushAllowed(db.manager,{userId:admin,data:{type:'field_request_created',requestId:claim.id}})).toBe(false);
  });
  it('delivers once to a registered browser independently of missing mobile FCM',async()=>{
    await push.subscribe(admin,subscription());
    const claim=(await create().expect(201)).body;
    await db.query(`UPDATE notifications SET status='failed'`);
    await Promise.all([push.dispatch(),push.dispatch()]);await push.dispatch();
    expect(send).toHaveBeenCalledTimes(1);
    const payload=JSON.parse(send.mock.calls[0][1] as string);expect(payload.requestId).toBe(claim.id);
    expect(payload.body).not.toContain('Kabeya');
    expect((await db.query('SELECT status,attempts FROM admin_web_push_deliveries'))[0]).toEqual({status:'sent',attempts:1});
  });
  it('does not replay requests created before browser opt-in',async()=>{
    await create().expect(201);await push.subscribe(admin,subscription());await push.dispatch();expect(send).not.toHaveBeenCalled();
  });
  it('persists retries, survives service restart and removes expired subscriptions',async()=>{
    const sub=subscription();await push.subscribe(admin,sub);await create().expect(201);
    send.mockRejectedValueOnce({statusCode:503});await push.dispatch();
    expect((await db.query('SELECT status,attempts FROM admin_web_push_deliveries'))[0]).toEqual({status:'pending',attempts:1});
    await db.query(`UPDATE admin_web_push_deliveries SET "retryAt"=now()-interval '1 second'`);
    send.mockRejectedValueOnce({statusCode:410});await push.dispatch();
    expect(send).toHaveBeenCalledTimes(2);expect(await db.query('SELECT * FROM admin_web_push_subscriptions')).toHaveLength(0);
  });
  it.each(['reviewed','demoted','disabled','read'])('suppresses retry when request/admin is %s',async reason=>{
    await push.subscribe(admin,subscription());const claim=(await create().expect(201)).body;
    send.mockRejectedValueOnce({statusCode:503});await push.dispatch();
    if(reason==='reviewed') await decide(claim.id,'REJECTED').expect(200);
    if(reason==='demoted') await db.query(`UPDATE users SET role='passenger' WHERE id=$1`,[admin]);
    if(reason==='disabled') await db.query(`UPDATE users SET "isActive"=false WHERE id=$1`,[admin]);
    if(reason==='read') await db.query(`UPDATE notifications SET "isRead"=true`);
    await db.query(`UPDATE admin_web_push_deliveries SET "retryAt"=now()-interval '1 second'`);await push.dispatch();
    expect(send).toHaveBeenCalledTimes(1);expect((await db.query('SELECT status FROM admin_web_push_deliveries'))[0].status).toBe('suppressed');
  });
  it('protects subscription ownership, validates providers and excludes sensitive config',async()=>{
    const sub=subscription();
    await request(app.getHttpServer()).get('/admin/web-push').set('x-test-user',agent).expect(403);
    const config=(await request(app.getHttpServer()).get('/admin/web-push').set('x-test-user',admin).expect(200)).body;
    expect(Object.keys(config).sort()).toEqual(['enabled','publicKey']);expect(config.enabled).toBe(true);
    await request(app.getHttpServer()).post('/admin/web-push').set('x-test-user',admin).send({...sub,userId:other}).expect(400);
    await request(app.getHttpServer()).post('/admin/web-push').set('x-test-user',admin).send({...sub,endpoint:'https://127.0.0.1/secret'}).expect(400);
    await request(app.getHttpServer()).post('/admin/web-push').set('x-test-user',admin).send(sub).expect(201);
    await push.unsubscribe(other,sub.endpoint);expect(await db.query('SELECT * FROM admin_web_push_subscriptions')).toHaveLength(1);
    await push.unsubscribe(admin,sub.endpoint);expect(await db.query('SELECT * FROM admin_web_push_subscriptions')).toHaveLength(0);
    for(const bad of ['http://fcm.googleapis.com/x','https://fcm.googleapis.com.attacker.test/x','https://fcm.googleapis.com:8443/x','https://user@fcm.googleapis.com/x']) expect(()=>validatePushEndpoint(bad)).toThrow();
  });

  it('searches full names with two words, protects access and hides contacts', async () => {
    const { body } = await candidate().expect(200);
    expect(body.items).toEqual([{ userId: target, firstName: 'Junior', lastName: 'K.' }]);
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
    expect(first.items).toHaveLength(10); expect(first.hasMore).toBe(true);
    expect(second.items).toHaveLength(10); expect(second.hasMore).toBe(true);
    const third = (await candidate(agent, 'kabeya mbuyi', 3).expect(200)).body;
    expect(third.items).toHaveLength(5); expect(third.hasMore).toBe(false);
    await candidate(agent, 'kabeya mbuyi', 4).expect(400);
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
