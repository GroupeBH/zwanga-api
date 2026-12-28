import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PersonalDocuments1780000185000 } from '../database/migrations/1780000185000-PersonalDocuments';
import { PersonalDocumentsService } from './personal-documents.service';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { ProServicesModule } from './pro-services.module';
import {
  renderDocument,
  samples,
  personalDocumentPdf,
} from './personal-document-render';

const draft = {
  title: 'Exemple',
  source:
    '# Titre\n{{nom}}\n| Début | {{dateDebut}} |\n| Montant | {{montantFC}} |',
  acceptance: true,
};
describe('Modèles privés', () => {
  it.each([
    '{{constructor}}',
    '{{secret}}',
    '{{nom}} {{',
    '{{data.name}}',
    '| 1 | 2 | 3 | 4 | 5 |',
    '{{ nom }}',
  ])('refuse %s', (source) => {
    expect(() => renderDocument({ ...draft, source }, samples)).toThrow();
  });
  it('refuse les champs absents et les substitutions récursives', () => {
    expect(() => renderDocument(draft, {})).toThrow();
    expect(() =>
      renderDocument(draft, { ...samples, nom: '{{organisation}}' }),
    ).toThrow();
  });
  it('produit un PDF et refuse une altération des caractères', async () => {
    const data = renderDocument(draft, samples);
    expect(data.variables).not.toHaveProperty('organisation');
    expect(
      (await personalDocumentPdf(data, 1, 'Test')).subarray(0, 4).toString(),
    ).toBe('%PDF');
    await expect(
      personalDocumentPdf(
        renderDocument(draft, { ...samples, nom: '🙂' }),
        1,
        'Test',
      ),
    ).rejects.toThrow();
  });
});

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('Documents privés HTTP et PostgreSQL', () => {
  const pg = new IsolatedPostgres(bin!);
  let db: DataSource, app: INestApplication;
  const [org, user, outsider, admin] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const base = '/pro-services/admin/document-models',
    mine = '/pro-services/mine/documents';
  const partner = '/partners/organizations/' + org + '/documents';
  const http = () => request(app.getHttpServer());
  beforeAll(async () => {
    db = await pg.start();
    await db.query(`CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text,"lastName" text,"deletedAt" timestamptz,"isActive" boolean DEFAULT true);
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY,status text DEFAULT 'ACTIVE',"displayName" text,"legalName" text);
      CREATE TABLE partner_members("organizationId" uuid,"userId" uuid,status text DEFAULT 'ACTIVE');
      CREATE TABLE vehicles(id uuid PRIMARY KEY,"ownerId" uuid,"isActive" boolean,"licensePlate" text);`);
    await db.query(
      `INSERT INTO users(id,"firstName") VALUES($1,'Test'),($2,'Autre')`,
      [user, outsider],
    );
    await db.query(
      `INSERT INTO partner_organizations(id,"displayName","legalName") VALUES($1,'Démo','Fictive SARL')`,
      [org],
    );
    await db.query(
      'INSERT INTO partner_members("organizationId","userId") VALUES($1,$2),($1,$3)',
      [org, user, outsider],
    );
    const runner = db.createQueryRunner();
    try {
      await new PersonalDocuments1780000185000().up(runner);
    } finally {
      await runner.release();
    }
    const mod = await Test.createTestingModule({
      // Exercise the same route ordering as the API, including /mine/:id.
      controllers: Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        ProServicesModule,
      ) as (new (...args: never[]) => object)[],
      providers: [
        {
          provide: PersonalDocumentsService,
          useValue: new PersonalDocumentsService(db),
        },
      ],
    })
      .useMocker(() => ({}))
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(ctx: ExecutionContext) {
          const r = ctx.switchToHttp().getRequest<{
            headers: { actor?: string };
            user?: { userId: string; role: string };
          }>();
          const userId = r.headers.actor;
          if (!userId) throw new UnauthorizedException();
          r.user = {
            userId,
            role: userId === admin ? 'super_admin' : 'driver',
          };
          return true;
        },
      })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        transformOptions: { enableImplicitConversion: true },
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
  it('sert la liste personnelle sans la confondre avec un identifiant de dossier', async () => {
    await http().get(mine).expect(401);
    await http().get(mine).set('actor', user).expect(200, []);
    await http()
      .get('/pro-services/mine/invalide')
      .set('actor', user)
      .expect(400);
  });
  it('refuse les conversions implicites de booléens et de montants', async () => {
    await http()
      .post(base)
      .set('actor', admin)
      .send({ ...draft, acceptance: 'false' })
      .expect(400);
    await http()
      .post(base + '/' + randomUUID() + '/resolve')
      .set('actor', admin)
      .send({ id: randomUUID(), recipientId: user, montantFC: '' })
      .expect(400);
  });
  it('préserve la version acceptée, les contrôles de rôle, la confidentialité et la concurrence', async () => {
    await http().get(base).expect(401);
    await http().get(base).set('actor', user).expect(403);
    const choices = base + '/recipient/' + user + '/options';
    await http().get(choices).set('actor', user).expect(403);
    expect(
      (
        (await http().get(choices).set('actor', admin).expect(200)).body as {
          organizations: unknown[];
        }
      ).organizations,
    ).toEqual([{ id: org, displayName: 'Démo' }]);
    await http()
      .post(base + '/preview')
      .set('actor', admin)
      .send(draft)
      .expect(201);
    const creation = await http()
      .post(base)
      .set('actor', admin)
      .send(draft)
      .expect(201);
    const { id } = creation.body as { id: string };
    const path = base + '/' + id;
    await http()
      .put(path)
      .set('actor', admin)
      .send({ ...draft, revision: 1 })
      .expect(200);
    await http()
      .post(path + '/publish')
      .set('actor', admin)
      .send({ revision: 1 })
      .expect(409);
    await http()
      .post(path + '/publish')
      .set('actor', admin)
      .send({ revision: 2 })
      .expect(201);
    await http()
      .put(path)
      .set('actor', admin)
      .send({ ...draft, revision: 3 })
      .expect(409);
    await expect(
      db.query(
        "UPDATE personal_document_versions SET title='interdit' WHERE id=$1",
        [id],
      ),
    ).rejects.toThrow();
    const input = {
      id: randomUUID(),
      recipientId: user,
      dateDebut: '2031-03-01',
      montantFC: 2500,
    };
    await http()
      .post(path + '/resolve')
      .set('actor', admin)
      .send({ ...input, vehicleId: randomUUID() })
      .expect(404);
    const resolved = await http()
      .post(path + '/resolve')
      .set('actor', admin)
      .send(input)
      .expect(201);
    const { proof } = resolved.body as { proof: string };
    await http()
      .post(path + '/issue')
      .set('actor', admin)
      .send({ ...input, proof, montantFC: 0 })
      .expect(409);
    const issued = await Promise.all(
      [1, 2].map(() =>
        http()
          .post(path + '/issue')
          .set('actor', admin)
          .send({ ...input, proof }),
      ),
    );
    expect(issued.map((r) => r.status).sort()).toEqual([201, 409]);
    const url = mine + '/' + input.id;
    await http()
      .get(url + '/pdf')
      .set('actor', outsider)
      .expect(404);
    await http()
      .post(url + '/open')
      .set('actor', outsider)
      .expect(404);
    const approved = { approved: true, digest: '0'.repeat(64) };
    await http()
      .post(url + '/accept')
      .set('actor', user)
      .send(approved)
      .expect(409);
    const opened = await http()
      .post(url + '/open')
      .set('actor', user)
      .expect(201);
    const body = opened.body as { digest: string; content: string };
    expect(body.content).toContain('2 500 FC');
    await http()
      .post(url + '/accept')
      .set('actor', user)
      .send(approved)
      .expect(409);
    approved.digest = body.digest;
    for (const value of ['false', 'true', 1, 0]) {
      await http()
        .post(url + '/accept')
        .set('actor', user)
        .send({ ...approved, approved: value })
        .expect(400);
    }
    await http()
      .post(url + '/accept')
      .set('actor', user)
      .send({ ...approved, approved: false })
      .expect(409);
    await http()
      .post(url + '/accept')
      .set('actor', outsider)
      .send(approved)
      .expect(404);
    await Promise.all(
      [1, 2].map(() =>
        http()
          .post(url + '/accept')
          .set('actor', user)
          .send(approved)
          .expect(201),
      ),
    );
    const pdf = await http()
      .get(url + '/pdf')
      .set('actor', user)
      .expect(200);
    const next = await http()
      .post(base)
      .set('actor', admin)
      .send({ ...draft, from: id, source: 'Nouveau' })
      .expect(201);
    await http()
      .post(base + '/' + (next.body as { id: string }).id + '/publish')
      .set('actor', admin)
      .send({ revision: 1 })
      .expect(201);
    const saved = await http()
      .get(url + '/pdf')
      .set('actor', user)
      .expect(200);
    expect(saved.body as unknown).toEqual(pdf.body as unknown);
    const history = await http().get(path).set('actor', admin).expect(200);
    const audit = history.body as {
      version: { archivedAt: string };
      events: { event: string }[];
    };
    expect(audit.version.archivedAt).toBeTruthy();
    expect(audit.events.filter((e) => e.event === 'accepted')).toHaveLength(1);
    expect(
      (
        (await http().get(mine).set('actor', user)).body as {
          acceptedAt: string;
        }[]
      )[0].acceptedAt,
    ).toBeTruthy();
  });
  it('réserve le document au destinataire membre actif de la bonne organisation', async () => {
    const creation = await http()
      .post(base)
      .set('actor', admin)
      .send({
        ...draft,
        source: '{{organisation}} · {{raisonSociale}}',
        acceptance: false,
      })
      .expect(201);
    const { id } = creation.body as { id: string };
    const path = base + '/' + id;
    await http()
      .post(path + '/publish')
      .set('actor', admin)
      .send({ revision: 1 })
      .expect(201);
    const input = { id: randomUUID(), recipientId: user, organizationId: org };
    const resolved = await http()
      .post(path + '/resolve')
      .set('actor', admin)
      .send(input)
      .expect(201);
    const { proof } = resolved.body as { proof: string };
    await http()
      .post(path + '/issue')
      .set('actor', admin)
      .send({ ...input, proof })
      .expect(201);
    const url = partner + '/' + input.id;
    await http()
      .get(mine + '/' + input.id + '/pdf')
      .set('actor', user)
      .expect(404);
    await http()
      .get(url + '/pdf')
      .set('actor', outsider)
      .expect(404);
    await http()
      .get(url + '/pdf')
      .set('actor', user)
      .expect(200);
    const opened = await http()
      .post(url + '/open')
      .set('actor', user)
      .expect(201);
    const body = opened.body as { digest: string; content: string };
    await http()
      .post(url + '/accept')
      .set('actor', user)
      .send({ approved: true, digest: body.digest })
      .expect(409);
    expect(body.content).toBe('Démo · Fictive SARL');
    await db.query('UPDATE partner_organizations SET "legalName"=NULL');
    await http()
      .post(path + '/resolve')
      .set('actor', admin)
      .send(input)
      .expect(400);
    await db.query("UPDATE partner_members SET status='INACTIVE'");
    await http()
      .get(url + '/pdf')
      .set('actor', user)
      .expect(404);
  });
});
