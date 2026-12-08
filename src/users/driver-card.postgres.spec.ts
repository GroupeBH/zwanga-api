import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { DriverProfessionalCards1780000159000 } from '../database/migrations/1780000159000-DriverProfessionalCards';
import { AdminDriverCardController, DriverCardController, PublicProfessionalCardController } from './driver-card.controller';
import { DriverCardService } from './driver-card.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('professional driver cards: PostgreSQL and HTTP', () => {
  const pg = new IsolatedPostgres(bin!);
  let db: DataSource, app: INestApplication, admin: string, driver: string, other: string, passenger: string;
  let failUpload = false;
  beforeAll(async () => {
    db = await pg.start();
    await db.query(`CREATE TABLE users(id uuid PRIMARY KEY,role text,status text DEFAULT 'pending_kyc',"isActive" boolean DEFAULT true)`);
    const runner = db.createQueryRunner();
    try { await new DriverProfessionalCards1780000159000().up(runner); } finally { await runner.release(); }
    const service = new DriverCardService(db, {
      saveFile: async (_file, folder, options) => { expect(folder).toBe('agents-profiles'); expect(options).toEqual({ storage: 's3' }); if (failUpload) throw new Error('Upload failed'); return 'agents-profiles/portrait.jpg'; },
      getPresignedUrlIfS3Key: async key => key ? `https://medias-zwanga.s3.eu-central-1.amazonaws.com/${key}?signature=test` : null,
    } as any);
    const mod = await Test.createTestingModule({ controllers: [AdminDriverCardController, DriverCardController, PublicProfessionalCardController], providers: [{ provide: DriverCardService, useValue: service }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate(ctx) { const r = ctx.switchToHttp().getRequest(); const id = r.headers['x-test-user']; if (!id) throw new UnauthorizedException(); r.user = { userId: id, role: id === admin ? 'admin' : 'driver' }; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  }, 90000);
  afterAll(async () => { if (app) await app.close(); await pg.stop(); }, 40000);
  beforeEach(async () => {
    failUpload = false;
    await db.query('TRUNCATE users,driver_professional_cards CASCADE');
    [admin, driver, other, passenger] = Array.from({ length: 4 }, () => randomUUID());
    await db.query(`INSERT INTO users(id,role) VALUES($1,'admin'),($2,'driver'),($3,'driver'),($4,'passenger')`, [admin, driver, other, passenger]);
  });
  const adminPath = () => `/admin/users/${driver}/professional-card`;
  const mine = (id = driver) => request(app.getHttpServer()).get('/users/me/professional-card').set('x-test-user', id);
  const save = (status = 'ACTIVE') => request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).field('firstName', 'Aline').field('lastName', 'Mbuyi').field('status', status).attach('photo', Buffer.from('image'), { filename: 'photo.jpg', contentType: 'image/jpeg' });
  it('lets only the admin issue a driver card without KYC, readable by its owner', async () => {
    expect((await mine().expect(200)).body).toMatchObject({ valid: false, issuanceStatus: 'DRAFT', role: 'DRIVER', administrationManaged: true });
    const { body } = await save().expect(200);
    expect(body).toMatchObject({ valid: true, role: 'DRIVER', accountActive: true, issuanceStatus: 'ACTIVE' });
    expect((await mine().expect(200)).body).toMatchObject({ cardId: body.cardId, photoUrl: body.photoUrl });
    expect((await mine(other).expect(200)).body).toMatchObject({ cardId: null, firstName: '', photoUrl: null });
    await mine(passenger).expect(403);
    await request(app.getHttpServer()).get(adminPath()).set('x-test-user', driver).expect(403);
    await request(app.getHttpServer()).put(adminPath()).set('x-test-user', driver).send({ status: 'ACTIVE' }).expect(403);
    await request(app.getHttpServer()).put('/users/me/professional-card').set('x-test-user', driver).send({ status: 'ACTIVE' }).expect(404);
    await request(app.getHttpServer()).get('/users/me/professional-card').expect(401);
  });
  it('keeps the draft S3 photo across reload and activation without another upload', async () => {
    const draft = await save('DRAFT').expect(200);
    expect(draft.body.photoUrl).toContain('/agents-profiles/');
    expect((await request(app.getHttpServer()).get(adminPath()).set('x-test-user', admin).expect(200)).body.photoUrl).toBe(draft.body.photoUrl);
    const activated = await request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'ACTIVE' }).expect(200);
    expect(activated.body).toMatchObject({ photoUrl: draft.body.photoUrl, valid: true });
  });
  it('verifies a card publicly without exposing full surname or account id and escapes HTML', async () => {
    const { body } = await save().expect(200);
    const path = `/public/professional-cards/${body.cardId}`;
    const verified = await request(app.getHttpServer()).get(path).expect(200);
    expect(verified.body).toMatchObject({ firstName: 'Aline', lastNameInitial: 'M.', role: 'DRIVER' });
    expect(verified.text).not.toContain('Mbuyi'); expect(verified.text).not.toContain(driver);
    expect(verified.headers['cache-control']).toBe('no-store');
    await request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).send({ firstName: '<img onerror=alert(1)>', lastName: 'Mbuyi', status: 'ACTIVE' }).expect(200);
    const html = await request(app.getHttpServer()).get(path).set('Accept', 'text/html').expect(200);
    expect(html.headers['content-type']).toContain('text/html'); expect(html.text).toContain('Chauffeur');
    expect(html.text).toContain('&lt;img onerror=alert(1)&gt;'); expect(html.text).not.toContain('<img onerror');
    await request(app.getHttpServer()).get(`/public/professional-cards/${randomUUID()}`).expect(404);
  });
  it('revokes a card and denies activation for a restricted account', async () => {
    const { body } = await save().expect(200);
    await request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'REVOKED' }).expect(200);
    expect((await mine().expect(200)).body.valid).toBe(false);
    await request(app.getHttpServer()).get(`/public/professional-cards/${body.cardId}`).expect(404);
    for (const status of ['inactive', 'suspended']) {
      await db.query('UPDATE users SET status=$2 WHERE id=$1', [driver, status]);
      await request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'ACTIVE' }).expect(400);
    }
    await db.query(`UPDATE users SET status='active',"isActive"=false WHERE id=$1`, [driver]);
    await request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'ACTIVE' }).expect(400);
  });
  it('refuses activation without a photo and invalid form fields', async () => {
    await request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'ACTIVE' }).expect(400);
    await request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).send({ firstName: '', lastName: 'Mbuyi', status: 'DRAFT' }).expect(400);
    await request(app.getHttpServer()).put(adminPath()).set('x-test-user', admin).send({ firstName: 'Aline', lastName: 'Mbuyi', status: 'DRAFT', userId: other }).expect(400);
  });
});
