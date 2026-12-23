import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { FieldReferralsController } from './field-referrals.controller';
import { FieldReferralsService } from './field-referrals.service';
import { PartnersService } from './partners.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'field referrals: real PostgreSQL and HTTP',
  () => {
    const pg = new IsolatedPostgres(bin!);
    let db: DataSource, app: INestApplication, partners: PartnersService;
    let org: string, agent: string, colleague: string, outsider: string;
    let organizationStatus = 'ACTIVE';
    const getReferrals = jest.fn();

    beforeAll(async () => {
      db = await pg.start();
      await db.query(`
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text,"lastName" text,phone text,role text DEFAULT 'passenger',status text DEFAULT 'active',"isActive" boolean DEFAULT true,"driverOnboardingRequestedAt" timestamptz,"driverCategory" text,"createdAt" timestamp DEFAULT now());
      CREATE TABLE referral_profiles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,"referredByUserId" uuid,"referredAt" timestamp,"createdAt" timestamp DEFAULT now());
      CREATE TABLE kyc_documents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,provider text DEFAULT 'aws',status text,"diditSessionStatus" text,"createdAt" timestamp DEFAULT now());
      CREATE TABLE vehicles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"ownerId" uuid,type text DEFAULT 'car',brand text DEFAULT 'Toyota',model text DEFAULT 'Vitz',color text DEFAULT 'Gris',"licensePlate" text DEFAULT '1234AB01',"isActive" boolean DEFAULT true,"createdAt" timestamp DEFAULT now());
      CREATE TABLE trips(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"driverId" uuid,status text,"isPrivate" boolean DEFAULT false,"departureLocation" text DEFAULT 'Gombe',"arrivalLocation" text DEFAULT 'Limete',"departureDate" timestamp DEFAULT now(),"completedAt" timestamp);
      CREATE TABLE bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"tripId" uuid,status text,"numberOfSeats" int);
      CREATE TABLE ratings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"ratedUserId" uuid,rating int);
      CREATE TABLE referral_rewards(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"referrerUserId" uuid,"referredUserId" uuid,"sourceType" text,"rewardTokens" decimal(14,2),"grossAmount" decimal(12,2) DEFAULT 99999,status text,"createdAt" timestamp DEFAULT now(),"holdUntil" timestamp DEFAULT now());
      CREATE TABLE partner_members("organizationId" uuid,"userId" uuid,role text);
      CREATE TABLE partner_field_leads("organizationId" uuid,phone text,"createdAt" timestamp);`);
      const members = {
        findOne: async ({ where }) => {
          const [member] = await db.query(
            'SELECT * FROM partner_members WHERE "organizationId"=$1 AND "userId"=$2',
            [where.organizationId, where.userId],
          );
          return (
            member && {
              ...member,
              organization: {
                status: organizationStatus,
                partnerTypes: [{ type: 'FIELD_MARKETING', status: 'ACTIVE' }],
              },
            }
          );
        },
      };
      partners = new PartnersService(
        {} as any,
        members as any,
        { manager: db.manager } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      const service = new FieldReferralsService(db, partners, {
        getReferrals,
      } as any);
      const mod = await Test.createTestingModule({
        controllers: [FieldReferralsController],
        providers: [{ provide: FieldReferralsService, useValue: service }],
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
    }, 90000);
    afterAll(async () => {
      if (app) await app.close();
      await pg.stop();
    }, 40000);

    beforeEach(async () => {
      organizationStatus = 'ACTIVE';
      await db.query(
        'TRUNCATE users,referral_profiles,kyc_documents,vehicles,trips,bookings,ratings,referral_rewards,partner_members,partner_field_leads',
      );
      [org, agent, colleague, outsider] = Array.from({ length: 4 }, () =>
        randomUUID(),
      );
      await db.query(
        `INSERT INTO partner_members VALUES($1,$2,'FIELD_AGENT'),($1,$3,'FIELD_SUPERVISOR')`,
        [org, agent, colleague],
      );
      getReferrals.mockReset();
      getReferrals.mockImplementation(async (userId, ids) =>
        (
          await db.query(
            'SELECT "userId" FROM referral_profiles WHERE "referredByUserId"=$1 AND id=ANY($2::uuid[])',
            [userId, ids],
          )
        ).map((row) => ({
          userId: row.userId,
          rewardWindowEndsAt: null,
          earnings: { earnedTokens: 12.5 },
        })),
      );
    });

    const referral = async (
      firstName: string,
      options: {
        by?: string;
        role?: string;
        requested?: boolean;
        kyc?: string;
        vehicle?: boolean;
        status?: string;
        phone?: string;
        referredAt?: string;
      } = {},
    ) => {
      const id = randomUUID();
      await db.query(
        `INSERT INTO users(id,"firstName","lastName",phone,role,status,"driverOnboardingRequestedAt") VALUES($1,$2,'Kasongo',$3,$4,$5,$6)`,
        [
          id,
          firstName,
          options.phone ?? '0812345678',
          options.role ?? 'passenger',
          options.status ?? 'active',
          options.requested ? new Date() : null,
        ],
      );
      await db.query(
        `INSERT INTO referral_profiles("userId","referredByUserId","referredAt") VALUES($1,$2,now() + $3::interval)`,
        [id, options.by ?? agent, options.referredAt ?? '-1 hour'],
      );
      if (options.kyc)
        await db.query(
          'INSERT INTO kyc_documents("userId",status) VALUES($1,$2)',
          [id, options.kyc],
        );
      if (options.vehicle)
        await db.query('INSERT INTO vehicles("ownerId") VALUES($1)', [id]);
      return id;
    };
    const driver = (firstName: string, options = {}) =>
      referral(firstName, {
        role: 'driver',
        kyc: 'approved',
        vehicle: true,
        ...options,
      });
    const trip = async (
      driverId: string,
      status = 'completed',
      isPrivate = false,
    ) => {
      const id = randomUUID();
      await db.query(
        `INSERT INTO trips(id,"driverId",status,"isPrivate","completedAt") VALUES($1,$2,$3,$4,CASE WHEN $3='completed' THEN now()::timestamp END)`,
        [id, driverId, status, isPrivate],
      );
      return id;
    };
    const get = (path = '', user = agent) =>
      request(app.getHttpServer())
        .get(`/partners/organizations/${org}/field/referrals${path}`)
        .set('x-test-user', user);

    it('lists only own referrals with their driver status, earnings and no phone or full name', async () => {
      const confirmed = await driver('Grâce');
      const promoted = await referral('Backoffice', { role: 'admin' });
      await get(`/${promoted}/contact`).expect(404);
      await get(`/${promoted}`).expect(404);
      await referral('Papy', {
        requested: true,
        kyc: 'pending',
        vehicle: true,
      });
      await referral('Ruth');
      await driver('Suspendu', { status: 'suspended' });
      await driver('Autre', { by: colleague });
      await trip(confirmed);
      await trip(confirmed, 'cancelled');

      const { body, text } = await get().expect(200);
      expect(body.counts).toEqual({ all: 4, drivers: 1, progress: 1 });
      const byName = Object.fromEntries(
        body.items.map((item) => [item.firstName, item]),
      );
      expect(byName.Grâce).toMatchObject({
        userId: confirmed,
        lastNameInitial: 'K.',
        driverStatus: 'active',
        confirmedDriver: true,
        completedTrips: 1,
        earnings: { earnedTokens: 12.5 },
      });
      expect(byName.Papy).toMatchObject({
        driverStatus: 'identity_pending',
        confirmedDriver: false,
      });
      expect(byName.Ruth.driverStatus).toBe('not_requested');
      expect(byName.Suspendu).toMatchObject({
        driverStatus: 'restricted',
        confirmedDriver: false,
      });
      expect(byName.Autre).toBeUndefined();
      expect(text).not.toMatch(/Kasongo|812345678/);
    });

    it('filters, searches without accents and paginates', async () => {
      await driver('Grâce', { referredAt: '-3 hours' });
      await driver('Merveille', { referredAt: '-2 hours' });
      await referral('Graciela', { requested: true });
      expect(
        (await get('?filter=drivers&limit=1&page=2').expect(200)).body,
      ).toMatchObject({ total: 2, items: [{ firstName: 'Grâce' }] });
      expect((await get('?filter=progress')).body.items).toHaveLength(1);
      const search = (await get('?search=GRACE%20k')).body;
      expect(search.items.map((item) => item.firstName)).toEqual(['Grâce']);
      await get('?filter=unknown').expect(400);
      await get('?limit=500').expect(400);
    });

    it('requires a field membership and hides the referrals of another agent', async () => {
      const mine = await driver('Grâce');
      const theirs = await driver('Autre', { by: colleague });
      await request(app.getHttpServer())
        .get(`/partners/organizations/${org}/field/referrals`)
        .expect(401);
      await get('', outsider).expect(403);
      await get(`/${mine}`, outsider).expect(403);
      await get(`/${theirs}`).expect(404);
      await get(`/${theirs}/trips`).expect(404);
      await get(`/${mine}`, colleague).expect(404);
      await get(`/${randomUUID()}`).expect(404);
      await get('/pas-un-uuid').expect(400);
    });

    it('gives the WhatsApp number of an own referral on demand only, logged without the number', async () => {
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
      const mine = await driver('Grâce', { phone: '0812345678' });
      const abroad = await referral('Ruth', { phone: '+33 6 12 34 56 78' });
      const unusable = await referral('Papy', { phone: '12345' });
      const suspended = await driver('Suspendu', { status: 'suspended' });
      const theirs = await driver('Autre', {
        by: colleague,
        phone: '0899999999',
      });

      const { body, text } = await get(`/${mine}/contact`).expect(200);
      expect(body).toEqual({ whatsappNumber: '243812345678' });
      expect(text).not.toMatch(/Kasongo/);
      expect((await get(`/${abroad}/contact`).expect(200)).body).toEqual({
        whatsappNumber: '33612345678',
      });
      const logged = log.mock.calls.map(([message]) => String(message));
      expect(logged).toEqual(
        expect.arrayContaining([expect.stringContaining(`referral=${mine}`)]),
      );
      expect(logged.join(' ')).not.toMatch(/812345678|612345678/);

      await get(`/${unusable}/contact`).expect(404);
      await get(`/${suspended}/contact`).expect(404);
      await get(`/${theirs}/contact`).expect(404);
      await get(`/${mine}/contact`, colleague).expect(404);
      await get(`/${mine}/contact`, outsider).expect(403);
      await get('/pas-un-uuid/contact').expect(400);

      // Une organisation suspendue garde la lecture mais ne peut plus contacter.
      organizationStatus = 'SUSPENDED';
      await get(`/${mine}`).expect(200);
      await get(`/${mine}/contact`).expect(403);
      log.mockRestore();
    });

    it('details vehicles, rating and only the agent share of rewards', async () => {
      const id = await driver('Grâce');
      await db.query(
        'INSERT INTO ratings("ratedUserId",rating) VALUES($1,5),($1,4)',
        [id],
      );
      await db.query(
        `INSERT INTO referral_rewards("referrerUserId","referredUserId","sourceType","rewardTokens",status) VALUES($1,$2,'booking_payment',7.25,'pending'),($3,$2,'booking_payment',50,'available')`,
        [agent, id, colleague],
      );
      const { body, text } = await get(`/${id}`).expect(200);
      expect(body).toMatchObject({
        averageRating: 4.5,
        totalRatings: 2,
        vehicles: [{ brand: 'Toyota', licensePlate: '•••01' }],
        earnings: { earnedTokens: 12.5 },
        rewards: [{ sourceType: 'booking_payment', rewardTokens: 7.25 }],
      });
      expect(text).not.toMatch(/99999|Kasongo|812345678|1234AB01/);
    });

    it('lists completed driver trips only and masks private routes', async () => {
      const id = await driver('Grâce');
      const open = await trip(id);
      const hidden = await trip(id, 'completed', true);
      await trip(id, 'ongoing');
      await db.query(
        `INSERT INTO bookings("tripId",status,"numberOfSeats") VALUES($1,'completed',2),($1,'completed',1),($1,'cancelled',4)`,
        [open],
      );
      const { body } = await get(`/${id}/trips`).expect(200);
      expect(body.total).toBe(2);
      const byId = Object.fromEntries(
        body.items.map((item) => [item.id, item]),
      );
      expect(byId[open]).toMatchObject({
        departureLocation: 'Gombe',
        arrivalLocation: 'Limete',
        passengers: 3,
      });
      expect(byId[hidden]).toMatchObject({
        isPrivate: true,
        departureLocation: null,
        arrivalLocation: null,
      });
      expect(
        (await get(`/${id}/trips?limit=1&page=2`)).body.items,
      ).toHaveLength(1);
    });

    it('counts a referral first trip in the monthly goal once', async () => {
      const period = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Kinshasa',
        year: 'numeric',
        month: '2-digit',
      })
        .format(new Date())
        .slice(0, 7);
      const count = (agents = [agent], month = period) =>
        partners['referralFirstTrips'](org, agents, month);
      await trip(await driver('Compté', { phone: '+243811111111' }));
      // Déjà conducteur avant son rattachement : aucun mérite pour l'agent.
      await trip(await driver('Ancien', { referredAt: '1 hour' }));
      await driver('Sans trajet');
      expect(await count()).toBe(1);

      // Déjà démarché par l'équipe : compté avec son dossier, quelle que soit l'écriture du numéro.
      await trip(await driver('Démarché', { phone: '0822222222' }));
      await db.query(
        `INSERT INTO partner_field_leads VALUES($1,'+243822222222',now() - interval '1 day')`,
        [org],
      );
      expect(await count()).toBe(1);
      await trip(
        await driver('Collègue', { by: colleague, phone: '0833333333' }),
      );
      expect(await count([agent, colleague])).toBe(2);
      expect(await count([agent], '2020-01')).toBe(0);
      expect(await count([])).toBe(0);
    });
  },
);
