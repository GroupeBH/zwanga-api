import { DocumentCallbackController } from './document-callback.controller';
import { ProServiceFinance } from './pro-service.finance';
import { DocumentIntakeService } from './document-intake.service';
import { DocumentIntakeController } from './document-intake.controller';
import sharp = require('sharp');
import { randomUUID } from 'crypto';
import { ConflictException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { User } from '../users/entities/user.entity';
import { KycDocument } from '../users/entities/kyc-document.entity';
import { contractDay } from './document-contract';
import { AddProServices1780000041000 } from '../database/migrations/1780000041000-AddProServices';
import { DocumentPackEstimates1780000165000 } from '../database/migrations/1780000165000-DocumentPackEstimates';
import { PRO_SERVICE_ENTITIES, ProServiceCase, ProServiceEvent, ProServiceOffering } from './pro-service.entities';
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
    } }), new EntitySchema({ name: 'KycDocument', target: KycDocument, tableName: 'kyc_documents', columns: {
      id: { type: 'uuid', primary: true }, userId: { type: 'uuid' }, status: { type: 'text' }, createdAt: { type: 'timestamptz' },
    } })] });
    await db.initialize();
    await db.query('CREATE TABLE kyc_documents (id uuid PRIMARY KEY, "userId" uuid, status text, "createdAt" timestamptz DEFAULT now())');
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
  describe('callback-only requests', () => {
    const req = (id: string) => ({ user: { userId: id } });
    const body = (source: string, extra = {}) => JSON.stringify({ source, contactConsent: true,
      application, submissionKey: randomUUID(), ...extra });
    const saveFile = jest.fn(), deleteFile = jest.fn(), getPresignedUrlIfS3Key = jest.fn();
    const controller = () => new DocumentCallbackController(store, { saveFile, deleteFile, getPresignedUrlIfS3Key } as any, {} as any);
    const image = { buffer: Buffer.from('synthetic') } as Express.Multer.File;
    beforeEach(async () => {
      jest.clearAllMocks();
      await db.query('TRUNCATE kyc_documents');
      saveFile.mockImplementation(async () => 'kyc/' + randomUUID() + '.jpg');
      deleteFile.mockResolvedValue(undefined);
      getPresignedUrlIfS3Key.mockResolvedValue('https://example.invalid/temporary');
    });

    it('requires exactly one identity photo, persists one receipt, reuses or replaces the file on edit', async () => {
      const server = controller(), initial = body('upload');
      await expect(server.identity(req(owner))).resolves.toEqual({ source: 'upload' });
      await expect(server.submit(req(owner), initial)).rejects.toThrow();
      await expect(server.submit(req(owner), body('kyc'))).rejects.toThrow();
      await expect(server.submit(req(owner), body('existing'))).rejects.toThrow();
      await expect(server.submit(req(owner), body('upload', { kycId: other }), image)).rejects.toThrow();
      const [{ id }, replay] = await Promise.all([server.submit(req(owner), initial, image), server.submit(req(owner), initial, image)]);
      expect(replay.id).toBe(id);
      expect(await store.db.getRepository(ProServiceCase).count()).toBe(1);
      expect(deleteFile.mock.calls.length).toBe(saveFile.mock.calls.length - 1);
      const account = await store.detail(id, owner);
      const admin = await store.detail(id);
      expect(account.callback).toBe(true);
      expect(account.status).toBe('submitted');
      expect(account.quote).toBeNull();
      expect(JSON.stringify([admin, account])).not.toMatch(/kyc\/|fileKey|fingerprint/);
      const ref = (admin.callback as { reference: string }).reference;
      await expect(server.identityFile(req(other), id, 'identity', ref)).resolves.toHaveProperty('url');
      await expect(server.identityFile(req(other), id, 'portrait', ref)).rejects.toThrow();
      await expect(server.identity(req(other), id)).rejects.toThrow();
      await expect(server.identity(req(owner), id)).resolves.toEqual({ source: 'existing' });
      const revision = { id, expectedUpdatedAt: account.updatedAt.toISOString() };
      const edited = body('existing', { revision, application: { ...application, description: 'Correction' } });
      await expect(server.submit(req(owner), edited)).resolves.toEqual({ id });
      await expect(server.submit(req(owner), edited)).resolves.toEqual({ id });
      await expect(server.submit(req(owner), body('upload', { revision }), image)).rejects.toThrow();
      expect(deleteFile.mock.calls.length).toBe(saveFile.mock.calls.length - 1);
      await expect(server.identityFile(req(other), id, 'identity', ref)).rejects.toThrow();
      revision.expectedUpdatedAt = (await find(id)).updatedAt.toISOString();
      await expect(server.submit(req(owner), body('upload', { revision }), image)).resolves.toEqual({ id });
    });

    it('binds only the approved KYC of this owner and never discloses its reference or files to the applicant', async () => {
      const server = controller(), kyc = randomUUID();
      await db.query('INSERT INTO kyc_documents(id, "userId", status) VALUES ($1,$2,$3)', [kyc, owner, 'approved']);
      await expect(server.identity(req(owner))).resolves.toEqual({ source: 'kyc' });
      await expect(server.identity(req(other))).resolves.toEqual({ source: 'upload' });
      await expect(server.submit(req(owner), body('upload'), image)).rejects.toThrow();
      const data = body('kyc');
      const { id } = await server.submit(req(owner), data);
      await expect(server.submit(req(owner), data)).resolves.toEqual({ id });
      await expect(server.submit(req(other), data)).rejects.toThrow();
      expect(saveFile).not.toHaveBeenCalled();
      const item = await store.detail(id, owner);
      expect(item.callback).toBe(true);
      expect(JSON.stringify(item)).not.toContain(kyc);
      const event = await db.getRepository(ProServiceEvent).findOneByOrFail({ caseId: id, action: 'document_callback' });
      expect(event.detail.kycId).toBe(kyc);
      await db.query('UPDATE kyc_documents SET status=$1 WHERE id=$2', ['rejected', kyc]);
      await expect(server.identityFile(req(other),id,'identity',event.id)).rejects.toThrow();
      await expect(server.identity(req(owner),id)).resolves.toEqual({ source: 'upload' });
    });
  });

  it('filters before paging and preserves tied sub-millisecond timestamps across pages', async () => {
    const at = '2031-04-04T23:30:00.123456Z';
    const insert = (name: string, code: string, date: string, count: number) =>
      db.query(`INSERT INTO pro_service_cases ("serviceCode", origin, "submissionKey", application, "createdAt")
        SELECT 'documents', 'web', gen_random_uuid(), $1::jsonb, $2::timestamptz FROM generate_series(1,$3::int)`,
        [JSON.stringify({ ...application, fullName: name, documents: [code] }), date, count]);
    await insert('Alpha', 'carte-rose', at, 23);
    await insert('Beta', 'assurance-auto', '2031-04-05T23:00:00Z', 22);
    const filters = { search: ' ALPHA ', documentCode: 'carte-rose', status: 'submitted' as const,
      from: '2031-04-04T23:00:00Z', toExclusive: '2031-04-05T23:00:00Z' };
    const first = await store.list(filters);
    expect(first.items).toHaveLength(20);
    const last = await store.list({ ...filters, cursor: first.nextCursor! });
    expect(last.items).toHaveLength(3);
    expect(last.nextCursor).toBeNull();
    expect(new Set([...first.items, ...last.items].map(row => row.id)).size).toBe(23);
    expect((await store.list({ search: 'alpha' })).items).toHaveLength(20);
    expect((await store.list({ search: '%' })).items).toHaveLength(0);
    expect((await store.list({ search: application.phone, documentCode: 'absent' })).items).toHaveLength(0);
    expect((await store.list({ ...filters, search: undefined, documentCode: undefined, from: at })).items.every(row => row.fullName === 'Alpha')).toBe(true);
    expect((await store.list(filters, owner)).items).toHaveLength(0);
    await expect(store.list({ from: at, toExclusive: at })).rejects.toThrow();
  });

  const find = (id: string) => db.getRepository(ProServiceCase).findOneByOrFail({ id });
  it('binds both approvals to the same JSONB snapshot with one receipt each under concurrent retries', async () => {
    const { id } = await store.create(payload(), owner);
    const configuration = new ProServiceConfiguration(store);
    const contract = { office: 'Demo office', rccm: 'T-01', nationalId: 'T-02', taxId: 'T-03', representative: 'Demo person',
      capacity: 'Demo', dossierRateBps: 1000, creditRateBps: 2000, taxRateBps: 1600 };
    await db.query('INSERT INTO kyc_documents(id, "userId", status) VALUES ($1,$2,$3)', [randomUUID(), owner, 'approved']);
    try {
      await configuration.update('documents', other, { availability: 'open', legalValidated: true, termsVersion: 'demo',
        termsText: 'Synthetic contract for a database test only. No legal significance.',
        validationReference: 'fixture', custodyCodes: [], documentContract: contract });
      await workflow.quote(id, other, { currency: 'USD', totalMinor: 13480, depositMinor: 1000, providerName: 'Demo',
        description: 'Synthetic document service', validUntil: '2040-01-01T12:00:00Z',
        installments: [{ dueDate: '2040-02-01T12:00:00Z', amountMinor: 12480 }], retainedDocuments: [],
        costBreakdown: { documents: [{ code: 'carte-rose', amountMinor: 10000 }], feesMinor: 3480 },
        repaymentInstructions: 'Synthetic channel only.', contractOffer: { termsVersion: 'demo', city: 'Test city',
          expectedUpdatedAt: (await find(id)).updatedAt.toISOString(), requiredPieces: ['Demo piece'] } });
      const profile = { birthDate: '1990-01-01', birthPlace: 'Test', address: 'Demo only', identityType: 'Test',
        identityNumber: 'DEMO', mobileMoney: '0000000000', vehicle: 'Model', chassis: 'TEST', plate: 'TEST', usage: 'privé', language: 'français' };
      await expect(workflow.preview(id, other, { quoteVersion: 1, profile })).rejects.toBeInstanceOf(NotFoundException);
      const preview = await workflow.preview(id, owner, { quoteVersion: 1, profile });
      const approve = () => workflow.accept(id, owner, { quoteVersion: 1, consent: true, agreement: {
        profile, digest: preview.digest, informationConfirmed: true, mandateReviewed: true } });
      await Promise.all([approve(), approve()]);
      expect((await store.list({})).items[0]).toMatchObject({ awaitingSignatures: true });
      await db.getRepository(ProServiceOffering).update({ code: 'documents' }, { availability: 'paused' });
      expect((await store.list({})).items[0].awaitingSignatures).toBeUndefined();
      await db.getRepository(ProServiceOffering).update({ code: 'documents' }, { availability: 'open' });
      expect(await store.detail(id, owner)).toMatchObject({ canAccept: false, acceptedAt: null, awaitingSignatures: true });
      const verify = () => workflow.verifySignatures(id, other, { quoteVersion: 1, digest: preview.digest,
        signaturesChecked: true, identityChecked: true, archiveReference: 'archive-demo', signedOn: contractDay(new Date()) });
      await Promise.all([verify(), verify()]);
      const read = await store.detail(id, owner);
      expect(read.status).toBe('accepted');
      expect(read.quote?.contract).toMatchObject(preview);
      expect(JSON.stringify(read)).not.toContain('archive-demo');
      expect(read.ledger).toHaveLength(0);
      for (const action of ['contract_approved', 'contract_verified', 'accepted'])
        expect(read.events.filter(e => e.action === action)).toHaveLength(1);
    } finally {
      await db.query('UPDATE pro_service_offerings SET terms = NULL');
      await db.query('TRUNCATE kyc_documents');
    }
  }, 30000);
  it('keeps legacy quotes independent and binds a signed submission, files and appointment to the owner', async () => {
    const legacy = await store.create(payload(), other);
    const s3 = { uploadFile: jest.fn(async () => 'pro/' + randomUUID()), deleteFile: jest.fn(async () => undefined),
      getPresignedUrl: jest.fn(async () => 'https://example.invalid/test') };
    const service = new DocumentIntakeService(store, s3 as any);
    const controller = new DocumentIntakeController(service);
    const config = { office: 'Demo office', rccm: 'T-01', nationalId: 'T-02', taxId: 'T-03', representative: 'Demo signatory',
      capacity: 'Demo', dossierRateBps: 1000, creditRateBps: 2000, taxRateBps: 1600 };
    const publication = { enabled: true, previousVersion: '', version: 'v1', legalValidated: true, validationReference: 'test-only',
      text: 'Synthetic clauses for testing only. No legal significance.', catalogueVersion: 1, validityDays: 14, city: 'Test city',
      repaymentInstructions: 'Synthetic example', config, documents: [
        { vehicle: 'moto' as const, code: 'carte-rose', pieces: ['Test ID'], priceMinor: 10000 },
        { vehicle: 'moto' as const, code: 'assurance-auto', pieces: ['Test ID','Photo'] }] };
    await service.publish(other, publication);
    await expect(service.publish(other, publication)).rejects.toThrow();
    await workflow.quote(legacy.id, other, { currency: 'USD', totalMinor: 10000, depositMinor: 0, providerName: 'Test',
      description: 'Test documents', validUntil: '2040-01-01', installments: [{ dueDate: '2040-02-01', amountMinor: 10000 }], retainedDocuments: [] });
    expect((await find(legacy.id)).quote?.intake).toBeUndefined();
    await expect(store.create(payload(), owner)).rejects.toThrow('signer');
    const draft = { submissionKey: randomUUID(), version: 'v1', application: { ...application, documentVehicleType: 'moto' as const,
      documents: ['carte-rose','assurance-auto'] }, contactConsent: true, profile: { birthDate: '1990-01-01', birthPlace: 'Test', address: 'Demo only',
      identityType: 'Test', identityNumber: 'DEMO', mobileMoney: '0000000000', vehicle: 'Model', chassis: 'TEST', plate: 'TEST', usage: 'privé', language: 'français' } };
    await db.query('TRUNCATE kyc_documents');
    await expect(service.preview(owner, draft)).rejects.toThrow('identité');
    await db.query('INSERT INTO kyc_documents(id, "userId", status) VALUES ($1,$2,$3)', [randomUUID(), owner, 'approved']);
    const preview = await service.preview(owner, draft);
    expect(preview.requiredPieces).toEqual(['Test ID','Photo']);
    expect(JSON.stringify(preview)).toContain('216,00 USD');
    const body = { ...draft, digest: preview.digest, labels: preview.requiredPieces, signedName: application.fullName,
      mention: 'Lu et approuvé', mandateReviewed: true, informationConfirmed: true };
    const files = await Promise.all(['red','green'].map(async background => ({ buffer: await sharp({ create: {
      width: 20, height: 20, channels: 3, background } }).png().toBuffer() } as Express.Multer.File)));
    const submit = () => controller.signed({ user: { userId: owner } }, JSON.stringify(body), files);
    await expect(service.submit(owner, body, files.slice(0,1))).rejects.toThrow('pièce');
    await expect(service.submit(owner, { ...body, signedName: 'Wrong' }, files)).rejects.toThrow('nom');
    await expect(service.submit(owner, { ...body, mention: 'no' }, files)).rejects.toThrow();
    await expect(service.submit(owner, { ...body, digest: '0'.repeat(64) }, files)).rejects.toThrow();
    await expect(service.submit(owner, body, [files[0],files[0]])).rejects.toThrow('même photo');
    expect(s3.deleteFile).toHaveBeenCalledTimes(1);
    const [{ id }, retry] = await Promise.all([submit(), submit()]);
    expect(retry.id).toBe(id);
    expect(s3.deleteFile).toHaveBeenCalledTimes(3);
    expect(await submit()).toEqual({ id });
    await expect(service.submit(owner, body, files.slice().reverse())).rejects.toThrow();
    const item = await store.detail(id, owner);
    expect(item.canEdit).toBe(true);
    expect(item.application.plate).toEqual(draft.profile.plate);
    expect(item.quote?.intake && 'receipt' in item.quote.intake).toBe(false);
    expect((await store.list({},owner)).items[0].appointmentState).toEqual('waiting');
    const finance = new ProServiceFinance(store,workflow);
    const funding = { kind: 'funding' as const, reference: 'demo-fund', evidence: 'Test evidence only', amountMinor: item.quote!.totalMinor };
    await expect(finance.record(id,other,funding)).rejects.toThrow();
    await expect(workflow.status(id,other,{status:'reviewing',message:'Test'})).rejects.toThrow();
    await expect(workflow.accept(id,owner,{quoteVersion:1, consent:true})).rejects.toThrow();
    expect(item.quote?.installments).toHaveLength(12);
    expect(item.quote?.installments.reduce((s,i)=>s+i.amountMinor,0)).toBe(item.quote?.totalMinor);
    expect(JSON.stringify(await store.detail(id))).not.toContain('pro/');
    expect((await service.attachment(id,other,0)).url).toContain('example.invalid');
    await expect(service.attachment(id,other,2)).rejects.toThrow();
    const proof = { quoteVersion: 1, digest: body.digest, identityChecked: true, signaturesChecked: true, piecesChecked: true,
      archiveReference: 'test-file', signedOn: contractDay(new Date()) };
    await expect(workflow.verifySignatures(id,other,proof)).rejects.toThrow('rendez-vous');
    const slot = { previousId: '', digest: body.digest, startsAt: new Date(Date.now()+600000).toISOString(), address: 'Test city' };
    await expect(service.appointment(id,other,slot)).rejects.toThrow('Action de rendez-vous invalide');
    await service.appointment(id,other,slot,true);
    const first = (await find(id)).quote!.intake!.appointment!.id;
    await expect(service.appointment(id,other,{ slotId: first, answer:'confirmed' })).rejects.toThrow();
    await service.appointment(id,owner,{ slotId:first,answer:'reschedule' });
    await expect(service.appointment(id,other,{ ...slot,previousId:first,previousState:'proposed' },true))
      .rejects.toThrow('Actualisez le dossier');
    expect((await find(id)).quote!.intake!.appointment).toMatchObject({ id:first, state:'reschedule' });
    await service.appointment(id,other,{ ...slot,previousId:first,previousState:'reschedule' },true);
    await expect(service.appointment(id,owner,{ slotId:first,answer:'confirmed' })).rejects.toThrow();
    const slotId = (await find(id)).quote!.intake!.appointment!.id;
    await service.appointment(id,owner,{ slotId,answer:'confirmed' });
    await expect(workflow.verifySignatures(id,other,{ ...proof,slotId })).rejects.toThrow();
    jest.useFakeTimers({ now: Date.now()+700000, doNotFake: ['nextTick','queueMicrotask','setImmediate','clearImmediate',
      'setTimeout','clearTimeout','setInterval','clearInterval','performance','hrtime'] });
    try {
      await expect(workflow.verifySignatures(id,other,{ ...proof,slotId,piecesChecked:false })).rejects.toThrow();
      await workflow.verifySignatures(id,other,{ ...proof,slotId,signedOn:contractDay(new Date(slot.startsAt)) });
      expect((await find(id)).status).toBe('accepted');
    } finally { jest.useRealTimers(); }
    expect((await store.detail(id,owner)).ledger).toHaveLength(0);
    expect((await store.list({},owner)).items[0].appointmentState).toEqual('ratified');
    await expect(workflow.status(id,other,{status:'processing',message:'Test'})).rejects.toThrow();
    await finance.record(id,other,funding);
    for (const status of ['processing','ready','completed'] as const)
      await workflow.status(id,other,{status,message:'Test'});
    expect((await store.currentDocumentCase(owner)).request?.id).toEqual(id);
    await finance.record(id,other,{...funding,reference:'demo-repay',kind:'repayment'});
    expect((await store.detail(id,owner)).finances.settled).toBe(true);
    expect((await store.currentDocumentCase(owner)).request).toBeNull();
  }, 30000);
  it('revises a pending quote in place, archives prior signatures and rejects stale appointments and clients', async () => {
    const { id } = await store.create(payload(), owner);
    const s3 = { uploadFile: jest.fn(async () => 'pro/' + randomUUID()), deleteFile: jest.fn(async () => undefined),
      getPresignedUrl: jest.fn(async (key: string) => 'https://example.invalid/' + key) };
    const service = new DocumentIntakeService(store, s3 as any);
    const config = { office: 'Demo office', rccm: 'T-01', nationalId: 'T-02', taxId: 'T-03', representative: 'Demo signatory',
      capacity: 'Demo', dossierRateBps: 1000, creditRateBps: 2000, taxRateBps: 1600 };
    const publication = { enabled: true, previousVersion: '', version: 'v1', legalValidated: true, validationReference: 'test-only',
      text: 'Synthetic clauses for testing only. No legal significance.', catalogueVersion: 1, validityDays: 14, city: 'Test city',
      repaymentInstructions: 'Synthetic example', config, documents: [
        { vehicle: 'moto' as const, code: 'carte-rose', pieces: ['Test ID'], priceMinor: 10000 },
        { vehicle: 'moto' as const, code: 'assurance-auto', pieces: ['Photo'], priceMinor: 20000 }] };
    await service.publish(other, publication);
    await db.query('TRUNCATE kyc_documents');
    await db.query('INSERT INTO kyc_documents(id, "userId", status) VALUES ($1,$2,$3)', [randomUUID(), owner, 'approved']);
    await workflow.quote(id, other, { currency: 'USD', totalMinor: 10000, depositMinor: 0, providerName: 'Test',
      description: 'Test documents', validUntil: '2040-01-01', installments: [{ dueDate: '2040-02-01', amountMinor: 10000 }], retainedDocuments: [] });
    const makeDraft = async (mode: 'full' | 'add_documents' | 'renewal' = 'full', documents = ['carte-rose']) => ({
      submissionKey: randomUUID(), version: 'v1', application: { ...application, documents, documentVehicleType: 'moto' as const },
      revision: { mode, id, expectedUpdatedAt:(await find(id)).updatedAt.toISOString() }, contactConsent:true,
      profile: { birthDate:'1990-01-01', birthPlace:'Test',address:'Demo only',identityType:'Test',identityNumber:'DEMO',
        mobileMoney:'0000000000',vehicle:'Model',chassis:'TEST',plate:'TEST',usage:'privé',language:'français' },
    });
    const sign = async (draft: Awaited<ReturnType<typeof makeDraft>>) => {
      const preview = await service.preview(owner,draft);
      return {...draft, digest:preview.digest,labels:preview.requiredPieces,signedName:application.fullName,
        mention:'Lu et approuvé', mandateReviewed:true, informationConfirmed:true};
    };
    const files = [{buffer:await sharp({create:{width:20,height:20,channels:3,background:'blue'}}).png().toBuffer()} as Express.Multer.File];
    const initial = await makeDraft();
    await expect(service.preview(other, initial)).rejects.toThrow();
    await expect(store.updateDocumentCase(id,owner,edit(await find(id)))).rejects.toThrow('signer');
    const body = await sign(initial);
    await expect(service.submit(owner,body,[])).rejects.toThrow();
    expect((await find(id)).quote?.version).toBe(1);
    const [first,retry] = await Promise.all([service.submit(owner,body,files),service.submit(owner,body,files)]);
    expect(first).toEqual({id}); expect(retry).toEqual(first);
    expect((await find(id)).quote?.version).toBe(2);
    expect(await db.getRepository(ProServiceCase).countBy({ownerId:owner})).toBe(1);
    const original = await service.attachment(id,other,0,body.digest);
    const stale = await sign(await makeDraft());
    await service.appointment(id,other,{previousId:'',digest:body.digest, startsAt:new Date(Date.now()+600000).toISOString(),
      address:'Test city'},true);
    const slotId = (await find(id)).quote!.intake!.appointment!.id;
    await service.appointment(id,owner,{slotId,answer:'confirmed'});
    await expect(service.submit(owner,stale,files)).rejects.toThrow('changé');
    const change = await sign(await makeDraft('full',['assurance-auto']));
    expect(change.labels).toEqual(['Photo']);
    await expect(service.submit(owner,{...change,digest:body.digest},files)).rejects.toThrow();
    expect((await find(id)).quote?.intake?.appointment?.state).toBe('confirmed');
    expect(await service.submit(owner,change,files)).toEqual({id});
    expect(await service.submit(owner,body,files)).toEqual({id});
    const updated = await store.detail(id,owner);
    expect(updated.quote?.version).toBe(3);
    expect(updated.quote?.totalMinor).toBe(26960);
    expect(updated.quote?.intake?.appointment).toBeUndefined();
    expect(updated.events.filter(e=>e.action==='contract_replaced')).toHaveLength(2);
    expect(JSON.stringify(await store.detail(id))).not.toContain('pro/');
    await expect(service.attachment(id,other,0,body.digest)).rejects.toThrow('changé');
    expect(await service.attachment(id,other,0,change.digest)).not.toEqual(original);
    await expect(service.appointment(id,owner,{slotId,answer:'reschedule'})).rejects.toThrow();
    const committed = await find(id);
    await db.getRepository(ProServiceCase).update(id,{status:'accepted',acceptedAt:new Date(),acceptedQuoteVersion:3});
    await expect(service.preview(owner,await makeDraft())).rejects.toThrow();
    await expect(service.preview(owner,await makeDraft('add_documents',['assurance-auto']))).rejects.toThrow();
    const extra = await sign(await makeDraft('add_documents'));
    const child = await service.submit(owner,extra,files);
    expect(child.id).not.toBe(id);
    expect((await find(child.id)).application.relatedDocumentCaseId).toBe(id);
    expect((await find(child.id)).quote?.totalMinor).toBe(13480);
    expect((await find(id)).quote).toEqual(committed.quote);
    expect(await store.detail(child.id,owner)).toMatchObject({awaitingSignatures:false,blockedByCommitment:true});
    expect((await store.currentDocumentCase(owner)).request?.id).toBe(child.id);
    await workflow.status(child.id,owner,{status:'cancelled',message:'Test'},true);
    expect((await store.currentDocumentCase(owner)).request?.id).toBe(id);
    await db.getRepository(ProServiceCase).update(id,{status:'completed'});
    const renewal = await service.submit(owner,await sign(await makeDraft('renewal',['assurance-auto'])),files);
    expect((await find(renewal.id)).application.relatedDocumentCaseId).toBe(id);
    expect((await find(id)).quote).toEqual(committed.quote);
    await workflow.status(renewal.id,owner,{status:'cancelled',message:'Test'},true);
    const archive = await find(renewal.id);
    expect(await store.currentDocumentCase(owner)).toEqual({
      request:null, cancelledRequest:{id:renewal.id,createdAt:archive.createdAt},
    });
    expect(await store.detail(renewal.id,owner)).toMatchObject({canEdit:true, canCreateNew:true});
    const fresh = { ...await makeDraft(), revision:undefined };
    const preview = await service.preview(owner,fresh);
    const submitted = await service.submit(owner,{...fresh,digest:preview.digest,labels:preview.requiredPieces,
      signedName:application.fullName,mention:'Lu et approuvé',mandateReviewed:true,informationConfirmed:true}, files);
    expect(submitted.id).not.toBe(renewal.id);
    expect((await find(submitted.id)).application.relatedDocumentCaseId).toBeUndefined();
    expect((await find(submitted.id)).quote?.version).toBe(1);
    expect(await find(renewal.id)).toEqual(archive);
    expect((await store.currentDocumentCase(owner)).request?.id).toBe(submitted.id);
    await expect(service.preview(owner,{...fresh,revision:{id:renewal.id,mode:'full',
      expectedUpdatedAt:archive.updatedAt.toISOString()}})).rejects.toThrow('en attente');
  }, 30000);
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
  it('allows a fresh request after cancellation without reusing the old file or exposing it to other users', async () => {
    const { id } = await store.create(payload(), owner);
    await workflow.status(id,owner,{status:'cancelled',message:'Test'},true);
    const archive = await find(id);
    expect(await store.currentDocumentCase(owner)).toEqual({ request:null, cancelledRequest:{id,createdAt:archive.createdAt} });
    expect(await store.currentDocumentCase(other)).toEqual({request:null});
    expect(await store.detail(id,owner)).toMatchObject({canEdit:true,canCreateNew:true});
    const request = payload();
    const fresh = await store.create(request,owner);
    expect(await store.create(request,owner)).toEqual(fresh);
    expect(fresh.id).not.toBe(id);
    expect((await store.currentDocumentCase(owner)).request?.id).toBe(fresh.id);
    expect(await store.detail(id,owner)).toMatchObject({canEdit:false,canCreateNew:false,currentDocumentId:fresh.id});
    await expect(store.updateDocumentCase(id,owner,edit(archive))).rejects.toThrow('déjà');
    expect(await find(id)).toEqual(archive);
    expect((await store.list({},owner)).items.map(row=>row.id)).toEqual([fresh.id,id]);
    await workflow.status(fresh.id,owner,{status:'cancelled',message:'Test'},true);
    expect((await store.currentDocumentCase(owner)).cancelledRequest?.id).toBe(fresh.id);
    await store.updateDocumentCase(id,owner,edit(archive));
    expect((await store.currentDocumentCase(owner)).request?.id).toEqual(id);
  });
  it('serializes creating a fresh dossier against reopening the cancelled one', async () => {
    const { id } = await store.create(payload(),owner);
    await workflow.status(id,owner,{status:'cancelled',message:'Test'},true);
    const dto = edit(await find(id));
    const replies = await Promise.allSettled([store.updateDocumentCase(id,owner,dto),store.create(payload(),owner)]);
    expect(replies.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(await db.getRepository(ProServiceCase).countBy({ownerId:owner,status:'submitted'})).toBe(1);
  });
  it('keeps the active parent in view when its supplement was cancelled', async () => {
    const {id} = await store.create(payload(),owner);
    await db.getRepository(ProServiceCase).update(id,{status:'accepted',acceptedAt:new Date()});
    const parent = await find(id);
    const child = await store.updateDocumentCase(id,owner,edit(parent));
    await workflow.status(child.id,owner,{status:'cancelled',message:'Test'},true);
    expect((await store.currentDocumentCase(owner)).request?.id).toBe(id);
    expect(await store.detail(child.id,owner)).toMatchObject({canEdit:true,canCreateNew:false,currentDocumentId:id});
    await expect(store.create(payload(),owner)).rejects.toThrow('déjà');
    const replacement = await store.updateDocumentCase(id,owner,edit(parent));
    expect(replacement.id).not.toBe(child.id);
    expect((await find(replacement.id)).application.relatedDocumentCaseId).toBe(id);
  });
  it.each(['submitted', 'reviewing', 'needs_info', 'quoted', 'accepted', 'processing', 'ready', 'rejected'] as const)(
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
    await db.query(`UPDATE pro_service_offerings SET availability = 'open', terms = $1 WHERE code = 'documents'`, [{ version: 1, custodyCodes: [], text: 'terms' }]);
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
    expect((await store.detail(child.id, owner)).canAccept).toBe(false);
    await db.getRepository(ProServiceCase).update(id, { status: 'completed' });
    expect((await store.detail(child.id, owner)).canAccept).toBe(true);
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
