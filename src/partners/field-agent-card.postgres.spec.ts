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
import {
  FieldAgentCardController,
  PublicFieldAgentController,
} from './field-agent-card.controller';
import { FieldAgentCardService } from './field-agent-card.service';
import { PartnersService } from './partners.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'field agent card: real PostgreSQL and HTTP',
  () => {
    const pg = new IsolatedPostgres(bin!);
    let db: DataSource, app: INestApplication;
    let org: string, agent: string, outsider: string, memberId: string;

    beforeAll(async () => {
      db = await pg.start();
      await db.query(`
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text,"lastName" text,phone text,"profilePicture" text,role text DEFAULT 'passenger',status text DEFAULT 'active',"isActive" boolean DEFAULT true);
      CREATE TABLE kyc_documents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,provider text DEFAULT 'aws',status text,"diditSessionStatus" text,"createdAt" timestamp DEFAULT now());
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,"displayName" text,status text DEFAULT 'ACTIVE',"partnerTypes" jsonb DEFAULT '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]');
      CREATE TABLE partner_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"organizationId" uuid,"userId" uuid,role text,status text DEFAULT 'ACTIVE',"createdAt" timestamp DEFAULT now());`);
      const members = {
        findOne: async ({ where }) => {
          const [member] = await db.query(
            `SELECT m.*, to_jsonb(o) AS organization FROM partner_members m JOIN partner_organizations o ON o.id=m."organizationId"
             WHERE m."organizationId"=$1 AND m."userId"=$2 AND m.status=$3`,
            [where.organizationId, where.userId, where.status],
          );
          return member;
        },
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
      const files = {
        getPresignedUrlIfS3Key: async (key: string | null) => {
          if (key === 'broken') throw new Error('S3 indisponible');
          return key?.startsWith('profiles/')
            ? `https://cdn.zwanga.test/${key}?signature=x`
            : key;
        },
      };
      const service = new FieldAgentCardService(db, partners, files as any);
      const mod = await Test.createTestingModule({
        controllers: [FieldAgentCardController, PublicFieldAgentController],
        providers: [{ provide: FieldAgentCardService, useValue: service }],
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

    const seed = async () => {
      await db.query(
        'TRUNCATE users,kyc_documents,partner_organizations,partner_members',
      );
      [org, agent, outsider] = [randomUUID(), randomUUID(), randomUUID()];
      await db.query(
        `INSERT INTO partner_organizations(id,"displayName") VALUES($1,'Équipe terrain Gombe')`,
        [org],
      );
      await db.query(
        `INSERT INTO users(id,"firstName","lastName",phone) VALUES($1,'Aline','Mbuyi','+243812345678'),($2,'Paul','Ilunga','+243899999999')`,
        [agent, outsider],
      );
      [{ id: memberId }] = await db.query(
        `INSERT INTO partner_members("organizationId","userId",role) VALUES($1,$2,'FIELD_AGENT') RETURNING id`,
        [org, agent],
      );
    };
    beforeEach(seed);

    const complete = async () => {
      await db.query(
        `UPDATE users SET "profilePicture"='profiles/aline.jpg' WHERE id=$1`,
        [agent],
      );
      await db.query(
        `INSERT INTO kyc_documents("userId",status) VALUES($1,'approved')`,
        [agent],
      );
    };
    const mine = (user = agent) =>
      request(app.getHttpServer())
        .get(`/partners/organizations/${org}/field/card`)
        .set('x-test-user', user);
    const verify = (id = memberId) =>
      request(app.getHttpServer()).get(`/public/field-agents/${id}`);

    it('issues the card only with a photo, both names and an approved identity', async () => {
      await db.query(
        `INSERT INTO kyc_documents("userId",status) VALUES($1,'pending')`,
        [agent],
      );
      expect((await mine().expect(200)).body).toMatchObject({
        cardId: null,
        valid: false,
        firstName: 'Aline',
        lastName: 'Mbuyi',
        photoUrl: null,
        organization: 'Équipe terrain Gombe',
        role: 'FIELD_AGENT',
        identityStatus: 'pending',
        requirements: { photo: false, names: true, identity: false },
        namesLocked: false,
      });
      await verify().expect(404);

      await complete();
      const { body, headers } = await mine().expect(200);
      expect(body).toMatchObject({
        cardId: memberId,
        valid: true,
        photoUrl: 'https://cdn.zwanga.test/profiles/aline.jpg?signature=x',
        identityStatus: 'approved',
        requirements: { photo: true, names: true, identity: true },
        organizationActive: true,
        eligibleRole: true,
        namesLocked: true,
      });
      expect(headers['cache-control']).toBe('private, no-store');
    });

    it('verifies a valid card without an account and without phone, full name or account id', async () => {
      await complete();
      const { body, text, headers } = await verify().expect(200);
      expect(body).toEqual({
        firstName: 'Aline',
        lastNameInitial: 'M.',
        photoUrl: 'https://cdn.zwanga.test/profiles/aline.jpg?signature=x',
        organization: 'Équipe terrain Gombe',
        role: 'FIELD_AGENT',
        memberSince: expect.any(String),
      });
      expect(text).not.toMatch(/Mbuyi|812345678|profiles\/aline\.jpg"/);
      expect(text).not.toContain(agent);
      expect(headers['cache-control']).toBe('no-store');
      expect(headers['x-robots-tag']).toContain('noindex');
    });

    it('invalidates the card as soon as membership, organization, account or identity is no longer valid', async () => {
      const cases: [string, () => string][] = [
        [
          `UPDATE partner_members SET status='REMOVED' WHERE id=$1`,
          () => memberId,
        ],
        [
          `UPDATE partner_members SET role='ORG_ADMIN' WHERE id=$1`,
          () => memberId,
        ],
        [
          `UPDATE partner_organizations SET status='SUSPENDED' WHERE id=$1`,
          () => org,
        ],
        [
          `UPDATE partner_organizations SET "partnerTypes"='[{"type":"FIELD_MARKETING","status":"SUSPENDED"}]' WHERE id=$1`,
          () => org,
        ],
        [`UPDATE users SET "isActive"=false WHERE id=$1`, () => agent],
        [`UPDATE users SET status='suspended' WHERE id=$1`, () => agent],
        [`UPDATE users SET "profilePicture"=NULL WHERE id=$1`, () => agent],
        [`UPDATE users SET "lastName"='  ' WHERE id=$1`, () => agent],
        // Un nouveau dossier refusé remplace l'ancienne validation.
        [
          `INSERT INTO kyc_documents("userId",status,"createdAt") VALUES($1,'rejected',now() + interval '1 minute')`,
          () => agent,
        ],
      ];
      for (const [sql, target] of cases) {
        await seed();
        await complete();
        await verify().expect(200);
        await db.query(sql, [target()]);
        const { status } = await verify();
        expect([sql, status]).toEqual([sql, 404]);
      }
    });

    it('keeps the card readable for a suspended organization but not valid, and checks access', async () => {
      await complete();
      await db.query(
        `UPDATE partner_organizations SET status='SUSPENDED' WHERE id=$1`,
        [org],
      );
      expect((await mine().expect(200)).body).toMatchObject({
        valid: false,
        cardId: null,
        organizationActive: false,
      });
      await request(app.getHttpServer())
        .get(`/partners/organizations/${org}/field/card`)
        .expect(401);
      await mine(outsider).expect(403);
      await request(app.getHttpServer())
        .get('/partners/organizations/pas-un-uuid/field/card')
        .set('x-test-user', agent)
        .expect(400);
      await verify(randomUUID()).expect(404);
      await request(app.getHttpServer())
        .get('/public/field-agents/pas-un-uuid')
        .expect(400);
    });

    it('never exposes a raw storage key when the photo cannot be signed', async () => {
      await complete();
      await db.query(`UPDATE users SET "profilePicture"='broken' WHERE id=$1`, [
        agent,
      ]);
      expect((await verify().expect(200)).body.photoUrl).toBeNull();
      await db.query(
        `UPDATE users SET "profilePicture"='http://insecure.test/a.jpg' WHERE id=$1`,
        [agent],
      );
      expect((await mine().expect(200)).body.photoUrl).toBeNull();
    });
  },
);
