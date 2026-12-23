import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import {
  Logger,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CanonicalPhoneIdentity1780000119000 } from '../database/migrations/1780000119000-CanonicalPhoneIdentity';
import { SmsMarketing1780000149000 } from '../database/migrations/1780000149000-SmsMarketing';
import { FieldReferralSms1780000161000 } from '../database/migrations/1780000161000-FieldReferralSms';
import { SmsMarketingConfig } from '../sms-marketing/sms.config';
import { SmsRepository } from '../sms-marketing/sms.repository';
import { SmsAudienceService } from '../sms-marketing/sms.audience';
import { SmsCampaignsService } from '../sms-marketing/sms.campaigns';
import { SmsDeliveryService } from '../sms-marketing/sms.delivery';
import { MobishastraMarketingTransport } from '../sms-marketing/mobishastra-marketing.transport';
import { PartnersService } from './partners.service';
import { FieldSmsService, fieldSmsPrefix } from './field-sms.service';
import { FieldSmsController } from './field-sms.controller';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'field agent SMS: isolated PostgreSQL, provider simulated',
  () => {
    jest.setTimeout(90000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource, app: INestApplication;
    let config: SmsMarketingConfig, repository: SmsRepository;
    let campaigns: SmsCampaignsService, delivery: SmsDeliveryService;
    let sms: FieldSmsService;
    const env: Record<string, string> = {};
    const transport = {
      configured: jest.fn(() => true),
      send: jest.fn(async (..._args: unknown[]) => ({
        accepted: true as boolean,
        code: '',
      })),
    };
    let org: string, agent: string, admin: string;
    let phoneSeq = 100;
    const codeOf = (e: any) => e?.getResponse?.().code;
    async function rejectCode(p: Promise<unknown>, code: string) {
      await expect(
        p.then(
          () => null,
          (e) => codeOf(e) ?? e?.constructor?.name,
        ),
      ).resolves.toBe(code);
    }
    async function user(extra: Record<string, unknown> = {}) {
      const values = {
        id: randomUUID(),
        phone: `+2439000${String(phoneSeq++).padStart(5, '0')}`,
        role: 'passenger',
        firstName: 'Jean',
        lastName: 'Test',
        isActive: true,
        isPhoneVerified: true,
        status: 'active',
        ...extra,
      };
      const fields = Object.keys(values);
      await db.query(
        `INSERT INTO users(${fields.map((f) => '"' + f + '"').join(',')}) VALUES(${fields.map((_, i) => '$' + (i + 1)).join(',')})`,
        Object.values(values),
      );
      return values.id;
    }
    async function referral(extra: Record<string, unknown> = {}, by = agent) {
      const id = await user(extra);
      await db.query(
        'INSERT INTO referral_profiles("userId","referredByUserId") VALUES($1,$2)',
        [id, by],
      );
      return id;
    }
    const send = (
      referralIds: string[],
      message = 'Bonjour {prenom}, un trajet vous attend !',
      requestId = randomUUID(),
      userId = agent,
    ) => sms.send(userId, org, { requestId, referralIds, message });

    beforeAll(async () => {
      db = await cluster.start();
      await db.query(`CREATE TABLE users(id uuid PRIMARY KEY,phone text,role text NOT NULL,"firstName" text,"lastName" text,
      "isActive" boolean NOT NULL DEFAULT true,"isPhoneVerified" boolean NOT NULL DEFAULT true,status text NOT NULL DEFAULT 'active',
      "deletedAt" timestamptz,"lastLoginAt" timestamp,"createdAt" timestamp NOT NULL DEFAULT now());
      CREATE TABLE referral_profiles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,"referredByUserId" uuid);
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,status text NOT NULL,"partnerTypes" jsonb NOT NULL);
      CREATE TABLE partner_members("organizationId" uuid,"userId" uuid,role text,status text DEFAULT 'ACTIVE');`);
      const q = db.createQueryRunner();
      await new CanonicalPhoneIdentity1780000119000().up(q);
      await db.query('ALTER TABLE users DISABLE TRIGGER USER');
      await new SmsMarketing1780000149000().up(q);
      await new FieldReferralSms1780000161000().up(q);
      await q.release();
      config = new SmsMarketingConfig({
        get: (key: string) => env[key],
      } as unknown as ConfigService);
      jest.spyOn(config, 'open').mockReturnValue(true);
      repository = new SmsRepository(db, config);
      campaigns = new SmsCampaignsService(
        repository,
        new SmsAudienceService(config),
        config,
        transport as unknown as MobishastraMarketingTransport,
      );
      delivery = new SmsDeliveryService(
        repository,
        campaigns,
        config,
        transport as unknown as MobishastraMarketingTransport,
      );
      // Même lecture que PartnersService.member : appartenance active et espace associé.
      const members = {
        findOne: async ({ where }) => {
          const [member] = await db.query(
            `SELECT m.*,to_jsonb(o) organization FROM partner_members m JOIN partner_organizations o ON o.id=m."organizationId"
            WHERE m."organizationId"=$1 AND m."userId"=$2 AND m.status=$3`,
            [where.organizationId, where.userId, where.status],
          );
          return member;
        },
      };
      const partners = new PartnersService(
        {} as any,
        members as any,
        { manager: db.manager } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      sms = new FieldSmsService(
        partners,
        repository,
        config,
        transport as unknown as MobishastraMarketingTransport,
      );
      const mod = await Test.createTestingModule({
        controllers: [FieldSmsController],
        providers: [{ provide: FieldSmsService, useValue: sms }],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate(ctx) {
            const r = ctx.switchToHttp().getRequest();
            if (!r.headers['x-test-user']) throw new UnauthorizedException();
            r.user = { userId: r.headers['x-test-user'] };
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
    });
    afterAll(async () => {
      if (app) await app.close();
      await delivery?.onModuleDestroy();
      await cluster.stop();
    });
    beforeEach(async () => {
      await db.query(
        'TRUNCATE sms_audit,sms_intents,sms_test_sends,sms_opt_outs,sms_campaign_recipients,sms_campaigns,referral_profiles,partner_members,partner_organizations,users CASCADE',
      );
      await db.query(
        `UPDATE sms_runtime SET "pauseReason"=NULL,failures=0,used=0,"nextSendAt"=now()-interval '1 second'`,
      );
      for (const key of Object.keys(env)) delete env[key];
      Object.assign(env, {
        SMS_MARKETING_ENABLED: 'true',
        SMS_MARKETING_LINK_HOST: 'z.test',
        SMS_MARKETING_OPT_OUT_BASE_URL: 'https://z.test/s/',
      });
      org = randomUUID();
      await db.query(
        `INSERT INTO partner_organizations VALUES($1,'ACTIVE','[{"type":"FIELD_MARKETING","status":"ACTIVE"}]')`,
        [org],
      );
      agent = await user({ firstName: 'Grâce', role: 'passenger' });
      admin = await user({ role: 'admin' });
      await db.query(
        `INSERT INTO partner_members("organizationId","userId",role) VALUES($1,$2,'FIELD_AGENT')`,
        [org, agent],
      );
      transport.send
        .mockReset()
        .mockResolvedValue({ accepted: true, code: '' });
      transport.configured.mockReturnValue(true);
    });

    it('queues one SMS per reachable own filleul, explains the others, never returns a phone', async () => {
      const papy = await referral({ firstName: 'Papy', role: 'driver' });
      const ruth = await referral({ firstName: 'Ruth' });
      const suspended = await referral({ status: 'suspended' });
      const unverified = await referral({ isPhoneVerified: false });
      const noPhone = await referral({ phone: null });
      const optedOut = await referral();
      const [{ phone }] = await db.query(
        'SELECT phone FROM users WHERE id=$1',
        [optedOut],
      );
      await db.query(
        `INSERT INTO sms_opt_outs(phone,source,reason) VALUES($1,'support','demande')`,
        [phone],
      );
      const colleague = await user();
      const someoneElse = await referral({}, colleague);
      const result = await send([
        papy,
        ruth,
        suspended,
        unverified,
        noPhone,
        optedOut,
        someoneElse,
        randomUUID(),
      ]);
      expect(result).toMatchObject({
        recipients: 2,
        segments: 2,
        replayed: false,
        windowOpen: true,
        excluded: {
          notReferral: 2,
          inactiveAccount: 1,
          noPhone: 1,
          unverifiedPhone: 1,
          optedOut: 1,
          frequencyCap: 0,
        },
      });
      expect(JSON.stringify(result)).not.toMatch(/\+243/);
      const rows = await db.query(
        `SELECT r."userId",r."renderedText",r.status,c.kind,c."organizationId",c.status cstatus
        FROM sms_campaign_recipients r JOIN sms_campaigns c ON c.id=r."campaignId" ORDER BY r."renderedText"`,
      );
      expect(rows.map((r) => r.userId).sort()).toEqual([papy, ruth].sort());
      expect(rows[0]).toMatchObject({
        kind: 'field',
        organizationId: org,
        status: 'queued',
        cstatus: 'sending',
      });
      expect(rows[0].renderedText).toMatch(
        // Prénom de l'agent sans « â » (alphabet SMS de base) ; espace avant « ! » retiré comme en administration.
        /^Grace \(agent Zwanga\) : Bonjour Papy, un trajet vous attend! Stop SMS: https:\/\/z\.test\/s\/[0-9A-Za-z]{8}$/,
      );
      const [audit] = await db.query(
        `SELECT "actorId",detail FROM sms_audit WHERE action='field_send'`,
      );
      expect(audit.actorId).toBe(agent);
      expect(JSON.stringify(audit.detail)).not.toMatch(/\+243|Bonjour/);
      // Un second message dans la fenêtre de fréquence n'est pas mis en file.
      await expect(send([papy])).resolves.toMatchObject({
        campaignId: null,
        recipients: 0,
        excluded: { frequencyCap: 1 },
      });
    });

    it('flags sensitive wording once without logging the text or a recipient', async () => {
      const id = await referral();
      const requestId = randomUUID();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      try {
        const message = 'Ne partagez jamais votre PIN. Exemple 3000 FC';
        const result = await send([id], message, requestId);
        await send([id], message, requestId);
        const events = warn.mock.calls.filter(([value]) => String(value).includes('FIELD_SMS_REVIEW'));
        expect(events).toEqual([[`FIELD_SMS_REVIEW campaign=${result.campaignId} signals=credentials,amount`]]);
      } finally {
        warn.mockRestore();
      }
    });

    it('replays the same request without sending twice and rejects a reused key', async () => {
      const papy = await referral({ firstName: 'Papy' });
      const requestId = randomUUID();
      const first = await send([papy], 'Bonjour !', requestId);
      const again = await send([papy], 'Bonjour !', requestId);
      expect(again).toMatchObject({
        campaignId: first.campaignId,
        recipients: 1,
        replayed: true,
      });
      const [{ n }] = await db.query(
        'SELECT count(*)::int n FROM sms_campaign_recipients',
      );
      expect(n).toBe(1);
      await rejectCode(
        send([papy], 'Autre message', requestId),
        'SMS_IDEMPOTENCY_CONFLICT',
      );
    });

    it('enforces the daily recipient limit of each agent', async () => {
      env.SMS_MARKETING_FIELD_DAILY_LIMIT = '3';
      const ids = await Promise.all([1, 2, 3, 4].map(() => referral()));
      await send(ids.slice(0, 2));
      await rejectCode(send(ids.slice(2)), 'SMS_FIELD_DAILY_LIMIT');
      await expect(sms.status(agent, org)).resolves.toMatchObject({
        dailyLimit: 3,
        usedToday: 2,
        remainingToday: 1,
      });
      await expect(send(ids.slice(2, 3))).resolves.toMatchObject({
        recipients: 1,
      });
      await rejectCode(send(ids.slice(3)), 'SMS_FIELD_DAILY_LIMIT');
    });

    it.each([
      ['Rendez-vous sur www.exemple.com', 'SMS_LINKS_FORBIDDEN'],
      ['Voir https://x.y/z', 'SMS_LINKS_FORBIDDEN'],
      ['Lien bit.ly/abc', 'SMS_LINKS_FORBIDDEN'],
      ['Ouvrez zwanga.app', 'SMS_LINKS_FORBIDDEN'],
      ['Bonjour {nom}', 'SMS_UNKNOWN_PLACEHOLDER'],
      ['   ', 'SMS_INVALID_MESSAGE'],
      ['a'.repeat(300), 'SMS_MESSAGE_TOO_LONG'],
    ])('refuses %j', async (message, code) => {
      const papy = await referral();
      await rejectCode(send([papy], message), code);
      const [{ n }] = await db.query(
        'SELECT count(*)::int n FROM sms_campaigns',
      );
      expect(n).toBe(0);
    });

    it('accepts a two-SMS message and refuses one a long first name pushes over', async () => {
      const short = await referral({ firstName: 'Al' });
      const prefix = fieldSmsPrefix('Grâce');
      // Unicode (ê) : 134 unités sur deux SMS, préfixe et lien de désinscription compris.
      const room = 134 - prefix.length - config.suffix().length;
      const message =
        'ê' + 'a'.repeat(room - 1 - 'Bonjour  '.length) + ' {prenom}';
      await expect(send([short], message)).resolves.toMatchObject({
        recipients: 1,
        segments: 2,
      });
      const long = await referral({ firstName: 'Bienvenu-Emmanuel' });
      await rejectCode(send([long], message), 'SMS_MESSAGE_TOO_LONG');
    });

    it('requires an active field space and enabled, configured SMS', async () => {
      const papy = await referral();
      await db.query(`UPDATE partner_organizations SET status='SUSPENDED'`);
      await rejectCode(send([papy]), 'ForbiddenException');
      await expect(sms.status(agent, org)).resolves.toMatchObject({
        organizationActive: false,
      });
      await db.query(`UPDATE partner_organizations SET status='ACTIVE'`);
      env.SMS_MARKETING_ENABLED = 'false';
      await rejectCode(send([papy]), 'SMS_DISABLED');
      await expect(sms.status(agent, org)).resolves.toMatchObject({
        enabled: false,
        unavailableReason: 'SMS_DISABLED',
      });
      env.SMS_MARKETING_ENABLED = 'true';
      transport.configured.mockReturnValue(false);
      await rejectCode(send([papy]), 'SMS_NOT_CONFIGURED');
      await rejectCode(sms.status(randomUUID(), org), 'ForbiddenException');
    });

    it('is delivered before an older admin campaign, and stops when the agent leaves', async () => {
      const older = await user();
      const [legacy] = await db.query(
        `INSERT INTO sms_campaigns(name,message,audience,status,"startedAt","launchedById","requestKey")
        VALUES('Promo','Promo','{}','sending',now()-interval '1 hour',$1,'legacy') RETURNING id`,
        [admin],
      );
      await db.query(
        `INSERT INTO sms_campaign_recipients("campaignId","userId",phone,"renderedText",segments,"optOutCode")
        SELECT $1,id,phone,'Promo',1,'Legacy01' FROM users WHERE id=$2`,
        [legacy.id, older],
      );
      const papy = await referral({ firstName: 'Papy' });
      const mine = await send([papy]);
      await expect(delivery.sendOne()).resolves.toBe(true);
      expect(transport.send).toHaveBeenCalledTimes(1);
      expect(transport.send.mock.calls[0][1]).toMatch(
        /^Grace \(agent Zwanga\)/,
      );
      await rejectCode(
        campaigns.duplicate(admin, mine.campaignId!, randomUUID()),
        'SMS_INVALID_STATE',
      );
      // Plus membre : la campagne suivante de l'agent est mise en pause, rien ne part.
      const ruth = await referral();
      const next = await send([ruth]);
      await db.query(
        `UPDATE sms_runtime SET "nextSendAt"=now()-interval '1 second'`,
      );
      await db.query(`UPDATE partner_members SET status='REMOVED'`);
      await expect(delivery.claim()).resolves.toBeNull();
      const [paused] = await db.query(
        'SELECT status,"pauseReason" FROM sms_campaigns WHERE id=$1',
        [next.campaignId],
      );
      expect(paused).toEqual({
        status: 'paused',
        pauseReason: 'PERMISSION_REVOKED',
      });
    });

    it('HTTP: validates input, reports status, and keeps numbers private', async () => {
      const papy = await referral({ firstName: 'Papy' });
      const url = `/partners/organizations/${org}/field/sms`;
      await request(app.getHttpServer()).get(url).expect(401);
      const bad = await request(app.getHttpServer())
        .post(url)
        .set('x-test-user', agent)
        .send({ referralIds: [papy], message: 'Bonjour' })
        .expect(400);
      expect(bad.body.code).toBe('SMS_INVALID_INPUT');
      await request(app.getHttpServer())
        .post(url)
        .set('x-test-user', agent)
        .send({
          requestId: randomUUID(),
          referralIds: Array.from({ length: 101 }, () => randomUUID()),
          message: 'Bonjour',
        })
        .expect(400);
      const sent = await request(app.getHttpServer())
        .post(url)
        .set('x-test-user', agent)
        .send({
          requestId: randomUUID(),
          referralIds: [papy],
          message: 'Bonjour {prenom} !',
        })
        .expect(201);
      expect(sent.body).toMatchObject({ recipients: 1 });
      expect(JSON.stringify(sent.body)).not.toMatch(/\+243/);
      const status = await request(app.getHttpServer())
        .get(url)
        .set('x-test-user', agent)
        .expect(200);
      expect(status.headers['cache-control']).toBe('private, no-store');
      expect(status.body).toMatchObject({
        enabled: true,
        prefix: 'Grace (agent Zwanga) : ',
        usedToday: 1,
        maxRecipients: 100,
        maxSegments: 2,
        recent: [
          {
            recipients: 1,
            queued: 1,
            message: 'Grace (agent Zwanga) : Bonjour {prenom} !',
          },
        ],
      });
      expect(JSON.stringify(status.body)).not.toMatch(/\+243/);
      const denied = await request(app.getHttpServer())
        .post(url)
        .set('x-test-user', randomUUID())
        .send({
          requestId: randomUUID(),
          referralIds: [papy],
          message: 'Bonjour',
        })
        .expect(403);
      expect(denied.body.code).toBe('SMS_FORBIDDEN');
    });
  },
);
