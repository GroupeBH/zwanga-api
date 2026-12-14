import { randomUUID } from 'crypto';
import { ConflictException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { User } from '../users/entities/user.entity';
import { AddProServices1780000041000 } from '../database/migrations/1780000041000-AddProServices';
import { DocumentPackEstimates1780000165000 } from '../database/migrations/1780000165000-DocumentPackEstimates';
import { PRO_SERVICE_ENTITIES, ProServiceCase, ProServiceEvent } from './pro-service.entities';
import { ProServiceStore } from './pro-service.store';
import { ProServiceWorkflow } from './pro-service.workflow';
import { UpdateDocumentCaseDto } from './pro-service.dto';
import { ProServiceConfiguration } from './pro-service.configuration';
import { defaultDocumentPacks } from './document-pack.defaults';
import { calculateDocumentPack } from './document-pack.calculation';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('document dossiers, continuations and concurrency on isolated PostgreSQL', () => {
  const cluster = new IsolatedPostgres(bin!);
  let db: DataSource, store: ProServiceStore, workflow: ProServiceWorkflow;
  const owner = randomUUID(), other = randomUUID();
  const application = { fullName: 'Test applicant', phone: '+0000000000', vehicleDescription: '', plate: '', documents: ['carte-rose'], description: '' };
  const payload = () => ({ serviceCode: 'documents' as const, submissionKey: randomUUID(), contactConsent: true, application });
  beforeAll(async () => {
    db = await cluster.start(); await db.destroy();
    db.setOptions({ entities: [...PRO_SERVICE_ENTITIES, new EntitySchema({ name: 'User', target: User, tableName: 'users', columns: {
      id: { type: 'uuid', primary: true }, isActive: { type: 'boolean' }, status: { type: 'text' }, isPhoneVerified: { type: 'boolean' },
    } })] });
    await db.initialize();
    await db.query('CREATE TABLE users (id uuid PRIMARY KEY, "isActive" boolean NOT NULL DEFAULT true, status text NOT NULL DEFAULT \'active\', "isPhoneVerified" boolean NOT NULL DEFAULT true)');
    const runner = db.createQueryRunner();
    try { await new AddProServices1780000041000().up(runner); await new DocumentPackEstimates1780000165000().up(runner); } finally { await runner.release(); }
    store = new ProServiceStore(db); workflow = new ProServiceWorkflow(store);
  }, 120000);
  afterAll(() => cluster.stop(), 40000);
  beforeEach(async () => {
    await db.query('UPDATE pro_service_offerings SET "documentPackConfig" = NULL');
    await db.query('TRUNCATE pro_service_events, pro_service_documents, pro_service_ledger, pro_service_cases, users');
    await db.query('INSERT INTO users(id) VALUES($1),($2)', [owner, other]);
  }, 30000);
  const find = (id: string) => db.getRepository(ProServiceCase).findOneByOrFail({ id });
  it('persists itemization and repayment instructions in the quoted JSON, scoped to its owner and frozen after acceptance', async () => {
    const { id } = await store.create(payload(), owner);
    const dto = { currency: 'USD' as const, totalMinor: 10000, depositMinor: 1000,
      providerName: 'Synthetic provider', description: 'Synthetic document service', validUntil: '2040-01-01T12:00:00Z',
      installments: [{ dueDate: '2040-02-01T12:00:00Z', amountMinor: 9000 }], retainedDocuments: [],
      costBreakdown: { documents: [{ code: 'carte-rose', amountMinor: 8500 }], feesMinor: 1500 },
      repaymentInstructions: 'Test channel only. Validate each receipt.' };
    await workflow.quote(id, other, dto);
    expect((await store.detail(id, owner)).quote).toMatchObject(dto);
    await expect(store.detail(id, other)).rejects.toThrow();
    await expect(workflow.quote(id, other, { ...dto, costBreakdown: { ...dto.costBreakdown,
      documents: [{ code: 'nouveau-permis', amountMinor: 8500 }] } })).rejects.toThrow('Détail du devis');
    const before = (await find(id)).quote;
    await db.getRepository(ProServiceCase).update(id, { status: 'accepted', acceptedAt: new Date(), acceptedQuoteVersion: 1 });
    await expect(workflow.quote(id, other, dto)).rejects.toThrow('plus recevoir');
    expect((await find(id)).quote).toEqual(before);
    expect(await db.query('SELECT * FROM pro_service_ledger')).toEqual([]);
  });
  const packPayload = () => ({ ...payload(), application: { ...application,
    documentPack: { code: 'moto' as const, version: 1 },
    documents: [...new Set(calculateDocumentPack(defaultDocumentPacks(), 'moto').documents.map(d => d.code))],
  } });
  it('stores server prices, replays a lost reply after repricing, and never modifies old quotes', async () => {
    const body = packPayload(), { id } = await store.create(body, owner);
    const before = await find(id);
    expect(before.application.documentPackEstimate?.totalMinor).toBe(55381);
    const configuration = new ProServiceConfiguration(store), config = defaultDocumentPacks();
    config.creditRateBps = 3000;
    await configuration.updateDocumentPacks(other, { expectedVersion: 1, config });
    await expect(store.create(body, owner)).resolves.toEqual({ id });
    await expect(store.create({ ...body, application: { ...body.application, documentPack: undefined } }, owner)).rejects.toThrow('déjà été utilisée');
    await expect(store.create({ ...body, submissionKey: randomUUID() }, other)).rejects.toThrow('changé');
    expect((await find(id)).application).toEqual(before.application);
    expect((await find(id)).quote).toBeNull();
    expect(await db.query('SELECT * FROM pro_service_ledger')).toEqual([]);
  });
  it('serializes competing admin price updates, audits one change, and keeps terms unchanged', async () => {
    const configuration = new ProServiceConfiguration(store);
    const before = await store.catalogue(true);
    const changes = await Promise.allSettled([1, 2].map(() => configuration.updateDocumentPacks(other, { expectedVersion: 1, config: defaultDocumentPacks() })));
    expect(changes.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(changes.filter(r => r.status === 'rejected')).toHaveLength(1);
    expect((await store.catalogue(true)).map(p => p.terms)).toEqual(before.map(p => p.terms));
    expect(await db.getRepository(ProServiceEvent).countBy({ action: 'document_packs_updated' })).toBe(1);
    const publicData = await store.documentPacks();
    expect(publicData).not.toHaveProperty('config'); expect(publicData).not.toHaveProperty('analysis'); expect(publicData.items).toHaveLength(4);
    expect((await store.documentPacks(true)).config?.version).toBe(2);
  });
  it('preserves a committed pack when adding documents, including a durable update replay', async () => {
    const body = packPayload(), { id } = await store.create(body, owner);
    await db.getRepository(ProServiceCase).update(id, { status: 'accepted', acceptedAt: new Date(), acceptedQuoteVersion: 1, quote: { version: 1, totalMinor: 55381 } as any });
    const before = await find(id);
    const dto = { mutationId: randomUUID(), expectedUpdatedAt: before.updatedAt.toISOString(), contactConsent: true,
      application: { ...body.application, documents: [...body.application.documents, 'attestation-perte'] } };
    await store.updateDocumentCase(id, owner, dto); await store.updateDocumentCase(id, owner, dto);
    const after = await find(id);
    expect(after.application.documentPackEstimate).toEqual(before.application.documentPackEstimate);
    expect(after.quote).toEqual(before.quote); expect(after.status).toBe('accepted');
    await expect(store.updateDocumentCase(id, owner, { ...dto, mutationId: randomUUID(), expectedUpdatedAt: after.updatedAt.toISOString(),
      application: { ...dto.application, documentPack: undefined, documents: [...dto.application.documents, 'carte-rose'] } })).rejects.toThrow('sans modifier');
  });
  it('refreshes an uncommitted pack only through an explicit new selection and keeps one dossier', async () => {
    const body = packPayload(), { id } = await store.create(body, owner), before = await find(id);
    const configuration = new ProServiceConfiguration(store), config = defaultDocumentPacks(); config.creditRateBps = 3000;
    await configuration.updateDocumentPacks(other, { expectedVersion: 1, config });
    const dto = { mutationId: randomUUID(), expectedUpdatedAt: before.updatedAt.toISOString(), contactConsent: true,
      application: { ...body.application, documentPack: { code: 'moto' as const, version: 2 } } };
    await store.updateDocumentCase(id, owner, dto);
    expect((await find(id)).application.documentPackEstimate?.version).toBe(2);
    expect((await find(id)).application.documentPackEstimate?.totalMinor).toBeGreaterThan(55381);
    await expect(store.create({ ...body, submissionKey: randomUUID() }, owner)).rejects.toThrow();
    expect(await db.getRepository(ProServiceCase).count()).toBe(1);
  });
  const edit = (item: ProServiceCase, overrides: Partial<UpdateDocumentCaseDto> = {}) => ({
    mutationId: randomUUID(), expectedUpdatedAt: item.updatedAt.toISOString(), contactConsent: true,
    application: { ...application, documents: ['carte-rose', 'assurance-auto'] }, ...overrides,
  });
  it('serializes concurrent different submission keys across instances, keeping one dossier', async () => {
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => new ProServiceStore(db).create(payload(), owner)));
    expect(results.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    for (const result of results.filter(value => value.status === 'rejected') as PromiseRejectedResult[])
      expect(result.reason.getResponse()).toMatchObject({ code: 'DOCUMENT_REQUEST_ALREADY_EXISTS' });
    expect(await db.getRepository(ProServiceCase).count()).toBe(1);
    expect(await db.getRepository(ProServiceEvent).count()).toBe(1);
  });
  it('replays simultaneous identical submissions and keeps other accounts independent', async () => {
    const dto = payload();
    const replies = await Promise.allSettled([store.create(dto, owner), store.create(dto, owner)]);
    expect(replies[0]).toEqual(replies[1]); expect(replies[0].status).toBe('fulfilled');
    await store.create(payload(), other);
    expect(await db.getRepository(ProServiceCase).count()).toBe(2);
  });
  it.each(['submitted', 'reviewing', 'needs_info', 'quoted', 'accepted', 'processing', 'ready', 'rejected', 'cancelled'] as const)(
    'never creates a second dossier after status %s', async status => {
      const { id } = await store.create(payload(), owner);
      await db.getRepository(ProServiceCase).update(id, { status });
      await expect(store.create(payload(), owner)).rejects.toBeInstanceOf(ConflictException);
      expect(await store.currentDocumentCase(owner)).toEqual({ request: { id, status, canEdit: true } });
      expect(await store.currentDocumentCase(other)).toEqual({ request: null });
    },
  );
  it.each(['rejected', 'cancelled', 'needs_info', 'quoted'] as const)('updates the same %s dossier and invalidates old acceptance without losing quote history', async status => {
    const { id } = await store.create(payload(), owner);
    await db.getRepository(ProServiceCase).update(id, { status, quote: { version: 3 } as any, customerMessage: 'Ancien message de décision' });
    const item = await find(id); const dto = edit(item);
    await store.updateDocumentCase(id, owner, dto);
    const updated = await find(id);
    expect(updated).toMatchObject({ id, status: 'submitted', quote: { version: 3 }, acceptedAt: null,
      application: { ...dto.application, documents: ['assurance-auto', 'carte-rose'] } });
    expect(updated.updatedAt.getTime()).toBeGreaterThan(item.updatedAt.getTime());
    expect(updated.customerMessage).toBe('');
    const receipt = await db.getRepository(ProServiceEvent).findOneByOrFail({ caseId: id, action: 'application_updated' });
    expect(receipt.detail.previousCustomerMessage).toBe('Ancien message de décision');
    await expect(workflow.accept(id, owner, { quoteVersion: 3, consent: true })).rejects.toThrow('changé ou a expiré');
    expect(await db.getRepository(ProServiceCase).count()).toBe(1);
  });
  it('replays an edit receipt after loss of response without overwriting subsequent edits', async () => {
    const { id } = await store.create(payload(), owner); const dto = edit(await find(id));
    await store.updateDocumentCase(id, owner, dto);
    const second = edit(await find(id), { application: { ...dto.application, description: 'Newer draft' } });
    await store.updateDocumentCase(id, owner, second);
    await expect(store.updateDocumentCase(id, owner, dto)).resolves.toEqual({ id });
    expect((await find(id)).application.description).toBe('Newer draft');
    expect(await db.getRepository(ProServiceEvent).countBy({ action: 'application_updated' })).toBe(2);
    await expect(store.updateDocumentCase(id, owner, { ...dto, application })).rejects.toThrow('déjà été utilisée');
  });
  it('prevents concurrent editors from overwriting each other', async () => {
    const { id } = await store.create(payload(), owner); const item = await find(id);
    const result = await Promise.allSettled([
      store.updateDocumentCase(id, owner, edit(item)),
      store.updateDocumentCase(id, owner, edit(item, { application: { ...application, description: 'Another draft' } })),
    ]);
    expect(result.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    const failure = result.find(value => value.status === 'rejected') as PromiseRejectedResult;
    expect(failure.reason.getResponse()).toMatchObject({ code: 'DOCUMENT_REQUEST_CHANGED' });
  });
  it.each(['accepted', 'processing', 'ready'] as const)('creates a supplement in %s without changing contract, money or custody', async status => {
    const { id } = await store.create(payload(), owner);
    await db.getRepository(ProServiceCase).update(id, { status, acceptedAt: new Date(), acceptedQuoteVersion: 2, quote: { version: 2 } as any });
    await db.query(`INSERT INTO pro_service_ledger("caseId",kind,"amountMinor",currency,reference,evidence,"recordedBy") VALUES($1,'funding',100,'CDF','test-ref','test-proof',$2)`, [id, owner]);
    await db.query(`INSERT INTO pro_service_documents("caseId",code,label,status) VALUES($1,'carte-rose','Test','held')`, [id]);
    const item = await find(id), dto = edit(item);
    await expect(store.updateDocumentCase(id, owner, { ...dto, application: { ...dto.application, documents: ['assurance-auto'] } })).rejects.toThrow('sans modifier');
    await expect(store.updateDocumentCase(id, owner, { ...dto, application: { ...dto.application, phone: '+0000000001' } })).rejects.toThrow('sans modifier');
    const child = await store.updateDocumentCase(id, owner, dto);
    expect(child.id).not.toBe(id);
    expect(await find(id)).toEqual(item);
    expect(await find(child.id)).toMatchObject({ status: 'submitted', acceptedAt: null, quote: null,
      application: { documents: ['assurance-auto'], relatedDocumentCaseId: id } });
    await expect(store.updateDocumentCase(id, owner, dto)).resolves.toEqual(child);
    expect(await db.query('SELECT kind,"amountMinor" FROM pro_service_ledger')).toEqual([{ kind: 'funding', amountMinor: 100 }]);
    expect(await db.query('SELECT status FROM pro_service_documents')).toEqual([{ status: 'held' }]);
    const event = await db.getRepository(ProServiceEvent).findOneByOrFail({ caseId: id, action: 'application_updated' });
    expect(event.detail).toMatchObject({ editMode: 'add_documents', addedDocuments: ['assurance-auto'], resultCaseId: child.id, invalidatedQuoteVersion: null });
  });
  it('quotes a supplement independently, preserves its link through edits and never changes the parent quote', async () => {
    const { id } = await store.create(payload(), owner);
    await db.getRepository(ProServiceCase).update(id, { status: 'accepted', acceptedAt: new Date(), quote: { version: 1 } as any });
    const parent = await find(id);
    const child = await store.updateDocumentCase(id, owner, edit(parent));
    const before = await find(child.id);
    await store.updateDocumentCase(child.id, owner, edit(before, { application: { ...application, documents: ['assurance-auto'], description: 'Précision du complément' } }));
    await workflow.quote(child.id, other, { currency: 'CDF', totalMinor: 10000, depositMinor: 10000,
      providerName: 'Prestataire test', description: 'Document complémentaire uniquement',
      validUntil: new Date(Date.now() + 86400000).toISOString(), installments: [], retainedDocuments: [] });
    expect(await find(child.id)).toMatchObject({ status: 'quoted', quote: { version: 1, totalMinor: 10000 }, application: { relatedDocumentCaseId: id } });
    expect(await find(id)).toEqual(parent);
    expect(await db.query('SELECT * FROM pro_service_ledger')).toEqual([]);
  });
  it('renews the same document after completion without overwriting the original dossier', async () => {
    const { id } = await store.create(payload(), owner);
    await db.getRepository(ProServiceCase).update(id, { status: 'completed', acceptedAt: new Date() });
    const parent = await find(id);
    const dto = edit(parent, { application });
    const child = await store.updateDocumentCase(id, owner, dto);
    expect(await find(child.id)).toMatchObject({ status: 'submitted', acceptedAt: null, application: { documents: ['carte-rose'], relatedDocumentCaseId: id } });
    expect(await find(id)).toEqual(parent);
    await expect(store.updateDocumentCase(id, owner, dto)).resolves.toEqual(child);
    expect((await store.currentDocumentCase(owner)).request?.id).toBe(child.id);
    await expect(store.create(payload(), owner)).rejects.toBeInstanceOf(ConflictException);
  });
  it('allows a fresh request after completion while serializing new concurrent submissions', async () => {
    const { id } = await store.create(payload(), owner);
    await db.getRepository(ProServiceCase).update(id, { status: 'completed' });
    const results = await Promise.allSettled([store.create(payload(), owner), store.create(payload(), owner)]);
    expect(results.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    expect(await db.getRepository(ProServiceCase).count()).toBe(2);
  });
  it('different continuation keys cannot create duplicate pending dossiers', async () => {
    const { id } = await store.create(payload(), owner);
    await db.getRepository(ProServiceCase).update(id, { status: 'accepted', acceptedAt: new Date() });
    const parent = await find(id);
    const results = await Promise.allSettled([store.updateDocumentCase(id, owner, edit(parent)), store.updateDocumentCase(id, owner, edit(parent))]);
    expect(results.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    const error = results.find(value => value.status === 'rejected') as PromiseRejectedResult;
    expect(error.reason.getResponse()).toMatchObject({ code: 'DOCUMENT_REQUEST_ALREADY_EXISTS' });
    expect(await find(id)).toEqual(parent);
    expect(await db.getRepository(ProServiceCase).count()).toBe(2);
  });
  it('rolls back the entire continuation when its source receipt cannot be saved', async () => {
    const { id } = await store.create(payload(), owner);
    await db.getRepository(ProServiceCase).update(id, { status: 'accepted', acceptedAt: new Date() });
    const parent = await find(id);
    await db.query(`ALTER TABLE pro_service_events ADD CONSTRAINT fail_continuation_audit CHECK(action <> 'application_updated')`);
    try {
      await expect(store.updateDocumentCase(id, owner, edit(parent))).rejects.toMatchObject({ code: '23514' });
      expect(await find(id)).toEqual(parent);
      expect(await db.getRepository(ProServiceCase).count()).toBe(1);
    } finally { await db.query('ALTER TABLE pro_service_events DROP CONSTRAINT fail_continuation_audit'); }
  });
  it('protects ownership, active accounts and other services', async () => {
    const { id } = await store.create(payload(), owner); const dto = edit(await find(id));
    await expect(store.updateDocumentCase(id, other, dto)).rejects.toBeInstanceOf(NotFoundException);
    await db.query('UPDATE users SET "isActive"=false WHERE id=$1', [owner]);
    await expect(store.updateDocumentCase(id, owner, dto)).rejects.toThrow('compte');
    await db.query('UPDATE users SET "isActive"=true WHERE id=$1', [owner]);
    await db.getRepository(ProServiceCase).update(id, { serviceCode: 'vehicles' });
    await expect(store.updateDocumentCase(id, owner, dto)).rejects.toThrow('ne peut plus être modifiée');
  });
  it('cannot bypass the rule by linking a public dossier, and never infers ownership from its phone', async () => {
    await store.create(payload(), owner);
    const anonymous = await store.create(payload(), null);
    await expect(workflow.linkOwner(anonymous.id, other, { ownerId: owner, evidence: 'Identity verified for fixture' })).rejects.toBeInstanceOf(ConflictException);
    expect((await find(anonymous.id)).ownerId).toBeNull();
  });
  it('rolls back the edit if audit persistence fails', async () => {
    const { id } = await store.create(payload(), owner); const before = await find(id);
    await db.query(`ALTER TABLE pro_service_events ADD CONSTRAINT fail_edit_audit CHECK(action <> 'application_updated')`);
    try {
      await expect(store.updateDocumentCase(id, owner, edit(before))).rejects.toMatchObject({ code: '23514' });
      expect(await find(id)).toEqual(before);
    } finally { await db.query('ALTER TABLE pro_service_events DROP CONSTRAINT fail_edit_audit'); }
  });
});

describe('document amendment transport', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const valid = { mutationId: randomUUID(), expectedUpdatedAt: '2026-11-09T12:00:00.000Z', contactConsent: true,
    application: { fullName: 'Test applicant', phone: '+0000000000', vehicleDescription: '', documents: ['carte-rose'], description: '' } };
  const validate = (body: unknown) => pipe.transform(body, { type: 'body', metatype: UpdateDocumentCaseDto });
  it('requires a dated snapshot, explicit consent and a mutation reference', async () => {
    await expect(validate(valid)).resolves.toBeInstanceOf(UpdateDocumentCaseDto);
    for (const patch of [{ mutationId: 'bad' }, { expectedUpdatedAt: 'yesterday' }, { contactConsent: false }, { application: null }, { ownerId: randomUUID() }, { status: 'accepted' }, { quote: {} }])
      await expect(validate({ ...valid, ...patch })).rejects.toThrow();
  });
});
