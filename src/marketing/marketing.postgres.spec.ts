import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { PDFDocument } from 'pdf-lib';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { CanonicalPhoneIdentity1780000119000 } from '../database/migrations/1780000119000-CanonicalPhoneIdentity';
import { SmsMarketing1780000149000 } from '../database/migrations/1780000149000-SmsMarketing';
import { FieldReferralSms1780000161000 } from '../database/migrations/1780000161000-FieldReferralSms';
import { MarketingManager1780000172000 } from '../database/migrations/1780000172000-MarketingManager';
import { SmsCampaignsService } from '../sms-marketing/sms.campaigns';
import { SmsAudienceService } from '../sms-marketing/sms.audience';
import { SmsDeliveryService } from '../sms-marketing/sms.delivery';
import { MobishastraMarketingTransport } from '../sms-marketing/mobishastra-marketing.transport';
import { SmsRepository } from '../sms-marketing/sms.repository';
import { SmsMarketingConfig } from '../sms-marketing/sms.config';
import { SmsAudienceDto } from '../sms-marketing/sms.dto';
import { debitManagerBudget } from '../sms-marketing/sms.manager';
import { MarketingAnalytics } from './marketing.analytics';
import { PageDto } from './marketing.dto';
import { marketingReport } from './marketing.report';
import { MarketingService } from './marketing.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'marketing manager on disposable PostgreSQL and PostGIS',
  () => {
    jest.setTimeout(120000);
    const cluster = new IsolatedPostgres(bin!);
    const migration = new MarketingManager1780000172000();
    const manager = randomUUID(),
      supervisor = randomUUID(),
      driver = randomUUID(),
      passenger = randomUUID(),
      agent = randomUUID(),
      zone = randomUUID();
    let db: DataSource,
      analytics: MarketingAnalytics,
      service: MarketingService;
    beforeAll(async () => {
      db = await cluster.start();
      await db.query(`CREATE EXTENSION postgis;
   CREATE TYPE users_role_enum AS ENUM ('passenger','driver','admin','super_admin','marketer');
   CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),phone text,role users_role_enum NOT NULL,
    "firstName" text DEFAULT 'Customer',"lastName" text DEFAULT 'Private',"isActive" boolean NOT NULL DEFAULT true,
    "isPhoneVerified" boolean NOT NULL DEFAULT true,status text NOT NULL DEFAULT 'active',"passwordChangeRequired" boolean DEFAULT false,
    "isDriver" boolean NOT NULL DEFAULT false,"deletedAt" timestamp,"lastLoginAt" timestamp,"createdAt" timestamp DEFAULT now(),
    CONSTRAINT "CHK_users_role_is_driver_consistency" CHECK (role::text IN ('admin','super_admin','driver','passenger')));
   CREATE TABLE trips(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"driverId" uuid,status text,"createdAt" timestamp,"completedAt" timestamp);
   CREATE TABLE trip_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"passengerId" uuid,status text,"createdAt" timestamp DEFAULT now(),"deletedAt" timestamp);
   CREATE TABLE bookings("passengerId" uuid,"tripId" uuid,status text);
   CREATE TABLE subscriptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,plan text,status text,"startDate" timestamp,"endDate" timestamp);
   CREATE TABLE kyc_documents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,status text,"createdAt" timestamp DEFAULT now());
   CREATE TABLE partner_organizations(id uuid PRIMARY KEY,"displayName" text,status text,"partnerTypes" jsonb);
   CREATE TABLE partner_members("userId" uuid,"organizationId" uuid,status text,role text,"createdAt" timestamp);
   CREATE TABLE referral_profiles("userId" uuid PRIMARY KEY,"referredByUserId" uuid,"referredAt" timestamp);
   CREATE TABLE zones(id uuid PRIMARY KEY,name text,active boolean,boundary geometry(MultiPolygon,4326));
   CREATE TABLE zone_assignments("departureZoneId" uuid,"tripId" uuid,"requestId" uuid);
   CREATE TABLE store_audit_logs(id uuid,"createdAt" timestamptz,"actorId" uuid,action text,"subjectId" text);
   CREATE TABLE mobile_campaigns(id uuid,category text,audience jsonb);`);
      const q = db.createQueryRunner();
      try {
        await new CanonicalPhoneIdentity1780000119000().up(q);
        await new SmsMarketing1780000149000().up(q);
        await new FieldReferralSms1780000161000().up(q);
        await q.startTransaction();
        await migration.up(q);
        await q.commitTransaction();
        await migration.down(q);
        await migration.up(q);
      } finally {
        if (q.isTransactionActive) await q.rollbackTransaction();
        await q.release();
      }
      analytics = new MarketingAnalytics(db);
      service = new MarketingService(db);
      await db.query(
        `INSERT INTO users(id,role,phone,"isDriver","createdAt") VALUES
    ($1,'marketing_manager','+243900000001',false,now()),($2,'super_admin','+243900000002',false,now()),
    ($3,'driver','+243900000003',true,now()-interval '20 days'),($4,'passenger','+243900000004',false,now()-interval '20 days'),
    ($5,'passenger','+243900000005',false,now()-interval '100 days'),(gen_random_uuid(),'marketer','+243900000006',false,now())`,
        [manager, supervisor, driver, passenger, agent],
      );
      await db.query(
        `INSERT INTO trips ("driverId",status,"createdAt","completedAt") VALUES
    ($1,'completed',now()-interval '13 days',now()-interval '11 days')`,
        [driver],
      );
      await db.query(
        `INSERT INTO bookings SELECT $1,id,'completed' FROM trips`,
        [passenger],
      );
      await db.query(
        `INSERT INTO subscriptions("userId",plan,status,"startDate","endDate")
    VALUES($1,'pro','active',now()-interval '15 days',now()+interval '3 days')`,
        [driver],
      );
      await db.query(
        `INSERT INTO referral_profiles VALUES($1,$2,now()-interval '20 days')`,
        [driver, agent],
      );
      await db.query(
        `INSERT INTO partner_organizations SELECT gen_random_uuid(),'Équipe','ACTIVE','[{"type":"FIELD_MARKETING","status":"ACTIVE"}]'::jsonb FROM generate_series(1,2)`,
      );
      await db.query(
        `INSERT INTO partner_members SELECT $1,id,'ACTIVE','FIELD_AGENT',now()-interval '40 days' FROM partner_organizations`,
        [agent],
      );
      await db.query(
        `INSERT INTO zones VALUES ($1,'Centre',true,ST_Multi(ST_MakeEnvelope(15,-5,16,-4,4326)))`,
        [zone],
      );
      await db.query(
        `INSERT INTO zone_assignments SELECT $1,id,NULL FROM trips`,
        [zone],
      );
    });
    afterAll(async () => cluster.stop());
    it('keeps both back office roles non-drivers and refuses a destructive rollback', async () => {
      await expect(
        db.query('UPDATE users SET "isDriver"=true WHERE id=$1', [manager]),
      ).rejects.toThrow(/CHK_users/);
      const q = db.createQueryRunner();
      try {
        await expect(migration.down(q)).rejects.toThrow(/Marketing accounts/);
      } finally {
        await q.release();
      }
    });
    it('measures conversion and mature returns without exposing the cohort', async () => {
      const data = await analytics.overview({});
      expect(data.current).toMatchObject({
        registrations: 2,
        drivers: 1,
        passengers: 1,
        activeRiders: 2,
        verifiedFirstTrips: 2,
        verifiedConversionPercent: 100,
        firstPro: 1,
        proAtEnd: 1,
        referred: 1,
        referredFirstTrips: 1,
        publishedTrips: 1,
        completedTrips: 1,
      });
      expect(data.current.retention[0]).toEqual({
        day: 7,
        eligible: 2,
        retained: 2,
        percent: 100,
      });
      expect(data.current.retention[1].percent).toBeNull();
      expect(data.previous.registrations).toBe(0);
      expect(data.series).toHaveLength(30);
      expect(JSON.stringify(data)).not.toMatch(/Customer|Private|243900/);
      const byRole = await analytics.overview({
        interval: 'week',
        role: 'passenger',
      });
      expect(byRole.current.registrations).toBe(1);
      expect(byRole.series.reduce((n, s) => n + s.registrations, 0)).toBe(1);
      const report = await analytics.overview({
        from: '2024-01-01',
        to: '2024-12-31',
      });
      const xls = await marketingReport(report, 'xls');
      expect(xls.buffer.toString()).toContain('2024-12-31');
      expect(xls.buffer.toString().match(/<Row>/g)?.length).toBeGreaterThan(
        366,
      );
      const pdf = await marketingReport(report, 'pdf');
      expect(
        (await PDFDocument.load(pdf.buffer)).getPageCount(),
      ).toBeGreaterThan(9);
    });
    it('suppresses small zones, attributes multi-team agents once and checks the same segments', async () => {
      const geo = await analytics.zones({});
      expect(geo.items[0]).toMatchObject({
        id: zone,
        suppressed: true,
        trips: null,
      });
      const field = await analytics.field({});
      expect(field.items).toHaveLength(1);
      expect(field.items[0]).toMatchObject({
        agentId: agent,
        referred: 1,
        converted: 1,
      });
      expect(await analytics.audience({ zoneId: zone })).toEqual({
        accounts: 2,
        drivers: 1,
        passengers: 1,
      });
      expect(
        await analytics.audience({ segment: 'pro_expiring' }),
      ).toMatchObject({ accounts: 1, drivers: 1 });
      expect(
        await analytics.audience({ segment: 'one_booking' }),
      ).toMatchObject({ accounts: 1, passengers: 1 });
      expect(
        await analytics.audience({ segment: 'new_passengers_without_trip' }),
      ).toMatchObject({ accounts: 1 });
      for (const segment of [
        'verified_drivers_without_publication',
        'inactive_drivers',
        'referred_without_trip',
      ] as const)
        expect(await analytics.audience({ segment })).toMatchObject({
          accounts: 0,
        });
    });
    it('locks the shared cap and does not reset consumption when lowering a budget', async () => {
      expect(await service.budget()).toMatchObject({
        dailyCredits: 0,
        remaining: 0,
      });
      await expect(
        service.setBudget(manager, { dailyCredits: 10, revision: 1 }),
      ).rejects.toMatchObject({ status: 403 });
      await service.setBudget(supervisor, { dailyCredits: 1, revision: 1 });
      const debit = () => db.transaction((m) => debitManagerBudget(m, 1));
      expect((await Promise.all([debit(), debit()])).sort()).toEqual([
        false,
        true,
      ]);
      await expect(
        service.setBudget(supervisor, { dailyCredits: 10, revision: 1 }),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        await service.setBudget(supervisor, { dailyCredits: 0, revision: 2 }),
      ).toMatchObject({ remaining: 0, used: 1 });
    });
    it('requires an independent active super admin and logs each transition once', async () => {
      const promo = {
        requestId: randomUUID(),
        code: 'TEST2026',
        title: 'Offre de découverte',
        maxUses: 12,
        discountPercent: 5,
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 86400000).toISOString(),
      };
      const created = await service.propose(manager, promo);
      expect((await service.propose(manager, promo)).id).toBe(created.id);
      await expect(
        service.propose(manager, { ...promo, discountPercent: 10 }),
      ).rejects.toMatchObject({ status: 409 });
      const review = {
        decision: 'approved' as const,
        revision: 1,
        reason: 'Validée',
      };
      await expect(
        service.review(manager, created.id, review),
      ).rejects.toMatchObject({ status: 403 });
      expect((await service.review(supervisor, created.id, review)).state).toBe(
        'approved',
      );
      await expect(
        service.review(supervisor, created.id, review),
      ).rejects.toMatchObject({ status: 409 });
      const own = await service.propose(supervisor, {
        ...promo,
        code: 'TEST2027',
        requestId: randomUUID(),
      });
      await expect(
        service.review(supervisor, own.id, review),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        (await service.withdraw(supervisor, own.id, { revision: 1 })).state,
      ).toBe('withdrawn');
      expect((await service.promotions(new PageDto())).total).toBe(2);
      expect(
        (await service.audit(new PageDto())).items.filter(
          (r: any) => r.targetId === created.id,
        ),
      ).toHaveLength(2);
    });
    it('protects nominal audiences and freezes a disjoint, stable SMS control before enforcing a reduced cap', async () => {
      const config = new SmsMarketingConfig(
        new ConfigService({
          SMS_MARKETING_ENABLED: 'true',
          SMS_MARKETING_LINK_HOST: 'z.test',
          SMS_MARKETING_OPT_OUT_BASE_URL: 'https://z.test/s/',
        }),
      );
      jest.spyOn(config, 'open').mockReturnValue(true);
      const repository = new SmsRepository(db, config),
        audience = new SmsAudienceService(config);
      const send = jest.fn(async () => ({ accepted: true, code: '' }));
      const transport = {
        configured: () => true,
        send,
      } as unknown as MobishastraMarketingTransport;
      const campaigns = new SmsCampaignsService(
        repository,
        audience,
        config,
        transport,
      );
      const delivery = new SmsDeliveryService(
        repository,
        campaigns,
        config,
        transport,
      );
      try {
        const request = {
          name: 'Test',
          message: 'Bonjour',
          requestId: randomUUID(),
          audience: new SmsAudienceDto(),
        };
        request.audience.phones = ['+243900000004'];
        await expect(campaigns.create(manager, request)).rejects.toMatchObject({
          status: 403,
        });
        const restricted = await campaigns.create(supervisor, request);
        await expect(
          campaigns.get(manager, restricted.id),
        ).rejects.toMatchObject({ status: 403 });
        expect(
          (await campaigns.list(manager, { page: 1, limit: 25 })).total,
        ).toBe(0);
        await db.query(
          `INSERT INTO users(role,phone,"createdAt") SELECT 'passenger','+243900001'||lpad(i::text,3,'0'),now()-interval '10 days' FROM generate_series(1,80) i`,
        );
        request.audience = Object.assign(new SmsAudienceDto(), {
          segment: 'new_passengers_without_trip',
          controlPercent: 30,
          experimentId: randomUUID(),
        });
        const c = await campaigns.create(manager, request);
        const test = { revision: 1, requestId: randomUUID() };
        await db.query(
          'UPDATE marketing_sms_budget SET "dailyCredits"=0,used=0',
        );
        await expect(delivery.test(manager, c.id, test)).rejects.toMatchObject({
          status: 409,
        });
        expect(send).not.toHaveBeenCalled();
        await db.query('UPDATE marketing_sms_budget SET "dailyCredits"=1000');
        await delivery.test(manager, c.id, test);
        const n = c.estimate.recipients;
        expect(n + c.estimate.controlRecipients).toBe(81);
        expect(n).toBeGreaterThan(0);
        expect(n).toBeLessThan(81);
        await campaigns.launch(manager, c.id, {
          revision: 1,
          requestId: randomUUID(),
          expectedRecipients: n,
          scheduledAt: null,
        });
        expect(await analytics.smsPerformance(c.id)).toMatchObject({
          assigned: n,
          controls: 81 - n,
          conversions: 0,
          mature: false,
        });
        expect(
          await db.query(
            `SELECT 1 FROM marketing_sms_control JOIN sms_campaign_recipients USING ("campaignId","userId")`,
          ),
        ).toHaveLength(0);
        await db.query(
          `UPDATE marketing_sms_budget SET "dailyCredits"=used; UPDATE sms_runtime SET "nextSendAt"=now()-interval '1 second'`,
        );
        expect(await delivery.claim()).toBeNull();
        expect((await campaigns.get(manager, c.id)).pauseReason).toBe(
          'SMS_MANAGER_BUDGET',
        );
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        await delivery.onModuleDestroy();
      }
    });
  },
);
