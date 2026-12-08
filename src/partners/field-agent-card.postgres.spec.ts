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
  AdminFieldAgentCardController,
} from './field-agent-card.controller';
import { FieldAgentCardService } from './field-agent-card.service';
import { PartnersService } from './partners.service';
import { FieldCardsAndRequests1780000158000 } from '../database/migrations/1780000158000-FieldCardsAndRequests';
import { ConfigService } from '@nestjs/config';
import { FileUploadService } from '../common/services/file-upload.service';
import sharp = require('sharp');

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'field agent card: real PostgreSQL and HTTP',
  () => {
    const pg = new IsolatedPostgres(bin!);
    let db: DataSource, app: INestApplication;
    let org: string, agent: string, outsider: string, memberId: string, admin: string;
    let s3Files: FileUploadService | undefined;

    beforeAll(async () => {
      db = await pg.start();
      await db.query(`
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text,"lastName" text,phone text,"profilePicture" text,role text DEFAULT 'passenger',status text DEFAULT 'active',"isActive" boolean DEFAULT true);
      CREATE TABLE kyc_documents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,provider text DEFAULT 'aws',status text,"diditSessionStatus" text,"createdAt" timestamp DEFAULT now());
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,"displayName" text,status text DEFAULT 'ACTIVE',"partnerTypes" jsonb DEFAULT '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]');
      CREATE TABLE partner_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"organizationId" uuid,"userId" uuid,role text,status text DEFAULT 'ACTIVE',"createdAt" timestamp DEFAULT now());`);
      const runner = db.createQueryRunner();
      try { await new FieldCardsAndRequests1780000158000().up(runner); } finally { await runner.release(); }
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
        saveFile: async (file: any, folder: 'agents-profiles', options: { storage?: 's3' }) => {
          expect(folder).toBe('agents-profiles');
          expect(options).toEqual({ storage: 's3' });
          return s3Files ? s3Files.saveFile(file, folder, options) : 'profiles/aline.jpg';
        },
        getPresignedUrlIfS3Key: async (key: string | null) => {
          if (s3Files) return s3Files.getPresignedUrlIfS3Key(key);
          if (key === 'broken') throw new Error('S3 indisponible');
          return key?.startsWith('profiles/')
            ? `https://cdn.zwanga.test/${key}?signature=x`
            : key;
        },
      };
      const service = new FieldAgentCardService(db, partners, files as any);
      const mod = await Test.createTestingModule({
        controllers: [FieldAgentCardController, PublicFieldAgentController, AdminFieldAgentCardController],
        providers: [{ provide: FieldAgentCardService, useValue: service }],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate(ctx) {
            const r = ctx.switchToHttp().getRequest();
            if (!r.headers['x-test-user']) throw new UnauthorizedException();
            r.user = { userId: r.headers['x-test-user'], role: r.headers['x-test-user'] === admin ? 'admin' : 'passenger' };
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
        'TRUNCATE users,kyc_documents,partner_organizations,partner_members,partner_field_requests CASCADE',
      );
      [org, agent, outsider] = [randomUUID(), randomUUID(), randomUUID()];
      admin = randomUUID();
      await db.query(`INSERT INTO users(id,role) VALUES($1,'admin')`, [admin]);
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
      await request(app.getHttpServer()).put(`/partners/admin/organizations/${org}/field/agents/${agent}/card`)
        .set('x-test-user', admin).field('firstName', 'Aline').field('lastName', 'Mbuyi').field('status', 'ACTIVE')
        .attach('photo', Buffer.from('mock image upload'), { filename: 'photo.jpg', contentType: 'image/jpeg' }).expect(200);
    };
    const mine = (user = agent) =>
      request(app.getHttpServer())
        .get(`/partners/organizations/${org}/field/card`)
        .set('x-test-user', user);
    const verify = (id = memberId) =>
      request(app.getHttpServer()).get(`/public/field-agents/${id}`);

    it('issues only a card explicitly prepared by an admin', async () => {
      await db.query(
        `INSERT INTO kyc_documents("userId",status) VALUES($1,'pending')`,
        [agent],
      );
      expect((await mine().expect(200)).body).toMatchObject({
        cardId: null,
        valid: false,
        firstName: '',
        lastName: '',
        photoUrl: null,
        organization: 'Équipe terrain Gombe',
        role: 'FIELD_AGENT',
        identityStatus: 'pending',
        requirements: { photo: false, names: false, identity: false },
        issuanceStatus: 'DRAFT',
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

    it('activates and verifies a card with approved identity while the account still has pending_kyc status', async () => {
      await db.query(`UPDATE users SET status='pending_kyc' WHERE id=$1`, [agent]);
      await complete();
      const path = `/partners/admin/organizations/${org}/field/agents/${agent}/card`;
      expect((await request(app.getHttpServer()).get(path).set('x-test-user', admin).expect(200)).body)
        .toMatchObject({ accountActive: true, identityStatus: 'approved', issuanceStatus: 'ACTIVE', valid: true });
      expect((await mine().expect(200)).body).toMatchObject({ valid: true, cardId: memberId });
      await verify().expect(200);
      expect((await db.query('SELECT status FROM users WHERE id=$1', [agent]))[0].status).toBe('pending_kyc');

      await db.query(`INSERT INTO kyc_documents("userId",status,"createdAt") VALUES($1,'pending',now() + interval '1 minute')`, [agent]);
      await request(app.getHttpServer()).put(path).set('x-test-user', admin)
        .send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'ACTIVE' }).expect(200);
      await verify().expect(200);
    });

    it.each(['not_started', 'pending', 'rejected'])('allows admin activation with identity %s', async (status) => {
      await db.query(`UPDATE users SET status='pending_kyc' WHERE id=$1`, [agent]);
      if (status !== 'not_started') await db.query(`INSERT INTO kyc_documents("userId",status) VALUES($1,$2)`, [agent, status]);
      const path = `/partners/admin/organizations/${org}/field/agents/${agent}/card`;
      const saved = await request(app.getHttpServer()).put(path).set('x-test-user', admin)
        .field('firstName', 'Aline').field('lastName', 'Mbuyi').field('status', 'ACTIVE')
        .attach('photo', Buffer.from('mock image upload'), { filename: 'photo.jpg', contentType: 'image/jpeg' }).expect(200);
      expect(saved.body).toMatchObject({ valid: true, identityStatus: status, accountActive: true });
      expect((await mine().expect(200)).body.valid).toBe(true);
      await verify().expect(200);
    });

    it('preserves an S3 photo after draft save, reload and activation without another upload', async () => {
      const objects = new Map<string, Buffer>();
      const key = `agents-profiles/${randomUUID()}.jpg`;
      try {
        s3Files = new FileUploadService(new ConfigService({ AWS_S3_BUCKET_NAME: 'medias-zwanga' }), {
          uploadFile: async (buffer: Buffer, folder: string, mime: string) => {
            expect(folder).toBe('agents-profiles'); expect(mime).toBe('image/jpeg');
            objects.set(key, buffer); return key;
          },
          getPresignedUrl: async (storedKey: string) => `https://medias-zwanga.s3.eu-central-1.amazonaws.com/${storedKey}?signature=test`,
        } as any);
        const photo = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#ff6418' } }).png().toBuffer();
        const path = `/partners/admin/organizations/${org}/field/agents/${agent}/card`;
        const saved = await request(app.getHttpServer()).put(path).set('x-test-user', admin)
          .field('firstName', 'Aline').field('lastName', 'Mbuyi').field('status', 'DRAFT')
          .attach('photo', photo, { filename: 'photo.png', contentType: 'image/png' }).expect(200);
        expect(saved.body.photoUrl).toBe(`https://medias-zwanga.s3.eu-central-1.amazonaws.com/${key}?signature=test`);
        const [member] = await db.query('SELECT "cardPhoto" FROM partner_members WHERE id=$1', [memberId]);
        expect(member.cardPhoto).toBe(key);
        expect((await sharp(objects.get(key)).metadata()).format).toBe('jpeg');
        const reloaded = await request(app.getHttpServer()).get(path).set('x-test-user', admin).expect(200);
        expect(reloaded.body.photoUrl).toBe(saved.body.photoUrl);
        expect((await mine().expect(200)).body.photoUrl).toBe(saved.body.photoUrl);
        const activated = await request(app.getHttpServer()).put(path).set('x-test-user', admin)
          .send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'ACTIVE' }).expect(200);
        expect(activated.body).toMatchObject({ photoUrl: saved.body.photoUrl, valid: true, identityStatus: 'not_started' });
        expect((await verify().expect(200)).body.photoUrl).toBe(saved.body.photoUrl);
      } finally {
        s3Files = undefined;
      }
    });

    it('keeps the existing card intact when S3 upload fails', async () => {
      await complete();
      const [before] = await db.query('SELECT "cardPhoto","cardFirstName","cardUpdatedAt" FROM partner_members WHERE id=$1', [memberId]);
      s3Files = new FileUploadService(new ConfigService({ AWS_S3_BUCKET_NAME: 'medias-zwanga' }), { uploadFile: async () => { throw new Error('S3 unavailable'); } } as any);
      try {
        const photo = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#ff6418' } }).png().toBuffer();
        await request(app.getHttpServer()).put(`/partners/admin/organizations/${org}/field/agents/${agent}/card`).set('x-test-user', admin)
          .field('firstName', 'Changed').field('lastName', 'Mbuyi').field('status', 'DRAFT')
          .attach('photo', photo, { filename: 'photo.png', contentType: 'image/png' }).expect(400);
        expect((await db.query('SELECT "cardPhoto","cardFirstName","cardUpdatedAt" FROM partner_members WHERE id=$1', [memberId]))[0]).toEqual(before);
      } finally { s3Files = undefined; }
    });

    it('reports restricted accounts and refuses their activation even with approved identity', async () => {
      for (const state of [{ status: 'inactive', active: true }, { status: 'suspended', active: true }, { status: 'pending_kyc', active: false }]) {
        await seed();
        await complete();
        await db.query('UPDATE users SET status=$2,"isActive"=$3 WHERE id=$1', [agent, state.status, state.active]);
        const path = `/partners/admin/organizations/${org}/field/agents/${agent}/card`;
        expect((await request(app.getHttpServer()).get(path).set('x-test-user', admin).expect(200)).body)
          .toMatchObject({ accountActive: false, identityStatus: 'approved', valid: false });
        const denied = await request(app.getHttpServer()).put(path).set('x-test-user', admin)
          .send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'ACTIVE' }).expect(400);
        expect(denied.body.message).toContain('compte');
        await verify().expect(404);
      }
    });

    it('invalidates the card as soon as membership, organization or account is no longer valid', async () => {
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
        [`UPDATE users SET status='inactive' WHERE id=$1`, () => agent],
        [`UPDATE partner_members SET "cardStatus"='REVOKED' WHERE id=$1`, () => memberId],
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
      await db.query(`UPDATE partner_members SET "cardPhoto"='broken' WHERE id=$1`, [
        memberId,
      ]);
      expect((await verify().expect(200)).body.photoUrl).toBeNull();
      await db.query(
        `UPDATE partner_members SET "cardPhoto"='http://insecure.test/a.jpg' WHERE id=$1`,
        [memberId],
      );
      expect((await mine().expect(200)).body.photoUrl).toBeNull();
    });

    it('rejects agent card writes and keeps personal profile changes separate', async () => {
      await complete();
      const path = `/partners/admin/organizations/${org}/field/agents/${agent}/card`;
      await request(app.getHttpServer()).get(path).set('x-test-user', agent).expect(403);
      await request(app.getHttpServer()).put(path).set('x-test-user', agent).send({ firstName: 'Fake', lastName: 'Name', status: 'ACTIVE' }).expect(403);
      await request(app.getHttpServer()).put(`/partners/organizations/${org}/field/card`).set('x-test-user', agent).send({ status: 'ACTIVE' }).expect(404);
      await db.query(`UPDATE users SET "firstName"='Personal',"lastName"='Changed',"profilePicture"=NULL WHERE id=$1`, [agent]);
      expect((await mine().expect(200)).body).toMatchObject({ firstName: 'Aline', lastName: 'Mbuyi', valid: true });
    });

    it('cannot publish a draft without a photo', async () => {
      const path = `/partners/admin/organizations/${org}/field/agents/${agent}/card`;
      const payload = { firstName: 'Aline', lastName: 'Mbuyi', status: 'ACTIVE' };
      await request(app.getHttpServer()).put(path).set('x-test-user', admin).send(payload).expect(400);
      await db.query(`INSERT INTO kyc_documents("userId",status) VALUES($1,'approved')`, [agent]);
      await request(app.getHttpServer()).put(path).set('x-test-user', admin).send(payload).expect(400);
      await request(app.getHttpServer()).put(path).set('x-test-user', admin).send({ ...payload, status: 'DRAFT' }).expect(200);
      await verify().expect(404);
    });
  },
);
