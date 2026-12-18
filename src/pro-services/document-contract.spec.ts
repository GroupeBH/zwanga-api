import { ValidationPipe } from '@nestjs/common';
import { checkContractConfig, checkContractOffer, contractDay, contractDigest, contractPreview } from './document-contract';
import { PreviewDocumentContractDto, VerifyDocumentSignaturesDto } from './document-contract.dto';
import { AcceptServiceQuoteDto, QuoteServiceDto } from './pro-service.dto';
import { ProServiceCase, ProServiceEvent, ProServiceOffering } from './pro-service.entities';
import { ProServiceFinance } from './pro-service.finance';
import { ProServiceWorkflow } from './pro-service.workflow';
import { KycStatus } from '../users/entities/kyc-document.entity';

const config = { office: 'Test office', rccm: 'T-01', nationalId: 'T-02', taxId: 'T-03', representative: 'Test signatory',
  capacity: 'Demo', dossierRateBps: 1000, creditRateBps: 2000, taxRateBps: 1600 };
const profile = { birthDate: '1990-01-01', birthPlace: 'Demo', address: 'Test address', identityType: 'Test', identityNumber: 'TEST-123',
  mobileMoney: '0000000000', vehicle: 'Test model', chassis: 'TEST-CHASSIS', plate: 'TEST', usage: 'privé', language: 'français' };
const terms = { version: 'test-v1', text: 'Synthetic clauses only. No financial or legal effect.', documentContract: config, custodyCodes: [] };
const quote = { currency: 'USD' as const, providerName: 'Test provider', description: 'Test operation', totalMinor: 13480, depositMinor: 1000,
  installments: [{ dueDate: '2040-02-01', amountMinor: 6240 }, { dueDate: '2040-03-01', amountMinor: 6240 }],
  retainedDocuments: [], validUntil: '2040-01-01', repaymentInstructions: 'Synthetic channel only.',
  costBreakdown: { feesMinor: 3480, documents: [{ code: 'carte-rose', amountMinor: 10000 }] },
  contractOffer: { termsVersion: terms.version, expectedUpdatedAt: '2026-12-17T11:00:00.000Z', city: 'Test city', requiredPieces: ['Test piece'] } };

function fixture() {
  const item = { id: 'case', serviceCode: 'documents', status: 'quoted', ownerId: 'owner', updatedAt: new Date(quote.contractOffer.expectedUpdatedAt),
    application: { fullName: 'Test applicant', phone: '0000000000', plate: 'TEST', documents: ['carte-rose'], documentVehicleType: 'private-car' },
    quote: { ...quote, version: 1, terms } } as unknown as ProServiceCase;
  const offering = { terms: { ...terms }, availability: 'open' };
  const identity = { status: KycStatus.APPROVED };
  const query = { where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getExists: jest.fn().mockResolvedValue(false) };
  const manager = { findOneBy: jest.fn(async entity => entity === ProServiceOffering ? offering :
      entity === ProServiceEvent ? { detail: { archiveReference: 'synthetic' } } : null),
    findOneByOrFail: jest.fn(async () => offering), findOne: jest.fn(async entity => entity === ProServiceOffering ? offering : identity),
    getRepository: () => ({ createQueryBuilder: () => query }), save: jest.fn() };
  const store = { db: { manager, transaction: (fn: any) => fn(manager) }, requireCase: jest.fn(async () => item),
    activeUser: jest.fn(), audit: jest.fn() };
  const service = new ProServiceWorkflow(store as any);
  const digest = contractPreview(item, profile).digest;
  const approval = { quoteVersion: 1, consent: true, agreement: { digest, profile, informationConfirmed: true, mandateReviewed: true } };
  const proof = { quoteVersion: 1, digest, signaturesChecked: true, identityChecked: true,
    archiveReference: 'synthetic', signedOn: contractDay(new Date()) };
  return { item, offering, identity, manager, store, service, approval, proof, finance: new ProServiceFinance(store as any, service) };
}

describe('Personalized paper document contracts', () => {
  it('generates an owner-scoped preview, exact fees, selected documents and dates without writing', async () => {
    const f = fixture();
    const doc = await f.service.preview('case', 'owner', { quoteVersion: 1, profile });
    const text = doc.sections.map(s => s.body).join('\n');
    expect(f.store.requireCase).toHaveBeenCalledWith(f.manager, 'case', 'owner');
    for (const part of ['Carte rose · 100,00 USD', '10,00 USD', '20,00 USD', '4,80 USD', '134,80 USD', '124,80 USD', '01/03/2040 · 62,40 USD', 'Test piece', terms.text])
      expect(text).toContain(part);
    expect(text).not.toContain('Permis de conduire');
    expect(contractDigest(doc.sections.map(({ body, title }) => ({ body, title })))).toBe(doc.digest);
    expect(f.manager.save).not.toHaveBeenCalled();
    expect(f.store.audit).not.toHaveBeenCalled();
  });
  it('does not allow an incomplete configuration, unresolved terms, custody, stale revision or wrong rates', () => {
    const { item } = fixture();
    expect(() => checkContractConfig(config, terms.text, [])).not.toThrow();
    expect(() => checkContractConfig({ ...config, rccm: '  ' }, terms.text, [])).toThrow();
    expect(() => checkContractConfig(config, '[délai]', [])).toThrow();
    expect(() => checkContractConfig(config, terms.text, ['carte-rose'])).toThrow();
    expect(() => checkContractOffer(item, { ...item.quote!, contractOffer: undefined })).toThrow();
    expect(() => checkContractOffer(item, { ...item.quote!, costBreakdown: { ...quote.costBreakdown, feesMinor: 3400 }, totalMinor: 13400 })).toThrow('taux');
    item.updatedAt = new Date(0);
    expect(() => checkContractOffer(item, item.quote!, true)).toThrow('Actualisez');
  });
  it('requires applicant agreement and authenticated independent verification before any funding or processing', async () => {
    const f = fixture();
    await expect(f.service.verifySignatures('case', 'admin', f.proof)).rejects.toThrow();
    await expect(f.service.accept('case', 'owner', { quoteVersion: 1, consent: true })).rejects.toThrow('Relisez');
    await f.service.accept('case', 'owner', f.approval);
    await f.service.accept('case', 'owner', f.approval);
    expect(f.item.status).toBe('quoted');
    expect(f.store.audit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.store.audit.mock.calls[0][4])).not.toContain(profile.identityNumber);
    await expect(f.finance.record('case', 'admin', { kind: 'deposit', amountMinor: 1, reference: 'test-only', evidence: 'synthetic test' })).rejects.toThrow('accepter');
    await expect(f.service.status('case', 'admin', { status: 'processing', message: '' })).rejects.toThrow();
    await expect(f.service.verifySignatures('case', 'owner', f.proof)).rejects.toThrow();
    for (const patch of [{ digest: '0'.repeat(64) }, { signedOn: '1980-01-01' }, { signedOn: '2099-01-01' },
      { signaturesChecked: false }, { identityChecked: false }, { archiveReference: '       ' }, { quoteVersion: 2 }])
      await expect(f.service.verifySignatures('case', 'admin', { ...f.proof, ...patch })).rejects.toThrow();
    f.identity.status = KycStatus.REJECTED;
    await expect(f.service.verifySignatures('case', 'admin', f.proof)).rejects.toThrow('identité');
    f.identity.status = KycStatus.APPROVED;
    await f.service.verifySignatures('case', 'admin', f.proof);
    await f.service.verifySignatures('case', 'admin', f.proof);
    await expect(f.service.verifySignatures('case', 'admin', { ...f.proof, archiveReference: 'another' })).rejects.toThrow('référence');
    expect(f.item.status).toBe('accepted');
    expect(f.store.audit.mock.calls.map(call => call[3])).toEqual(['contract_approved', 'contract_verified', 'accepted']);
  });
  it('invalidates changed identities, forged confirmations and edited snapshots', async () => {
    const f = fixture();
    for (const patch of [{ mandateReviewed: false }, { informationConfirmed: false }, { profile: { ...profile, birthPlace: 'Another' } },
      { profile: { ...profile, plate: 'OTHER' } }, { profile: { ...profile, address: 'Line\nForged' } }])
      await expect(f.service.accept('case', 'owner', { ...f.approval, agreement: { ...f.approval.agreement, ...patch } })).rejects.toThrow();
    await f.service.accept('case', 'owner', f.approval);
    f.item.quote!.contract!.sections[2].body = 'tampered';
    await expect(f.service.verifySignatures('case', 'admin', f.proof)).rejects.toThrow();
  });
  it('will not verify an expired, withdrawn, superseded or cancelled proposal', async () => {
    const f = fixture();
    await f.service.accept('case', 'owner', f.approval);
    f.item.quote!.validUntil = '2000-01-01';
    await expect(f.service.verifySignatures('case', 'admin', f.proof)).rejects.toThrow('expiré');
    f.item.quote!.validUntil = quote.validUntil;
    f.offering.terms.version = 'new-version';
    await expect(f.service.verifySignatures('case', 'admin', f.proof)).rejects.toThrow('bloqué');
    f.offering.terms.version = terms.version;
    await f.service.quote('case', 'admin', quote);
    expect(f.item.quote?.contract).toBeUndefined();
    await expect(f.service.verifySignatures('case', 'admin', f.proof)).rejects.toThrow();
    f.item.status = 'cancelled';
    await expect(f.service.preview('case', 'owner', { quoteVersion: 2, profile })).rejects.toThrow();
  });
  it('rejects injected server state and invalid profile dates at the API boundary', async () => {
    const pipe = new ValidationPipe({ transform: true, transformOptions: { enableImplicitConversion: true }, whitelist: true, forbidNonWhitelisted: true });
    const validate = (metatype: any, value: unknown) => pipe.transform(value, { type: 'body', metatype });
    const f = fixture();
    await validate(QuoteServiceDto, quote);
    await validate(AcceptServiceQuoteDto, f.approval);
    await validate(VerifyDocumentSignaturesDto, f.proof);
    await expect(validate(VerifyDocumentSignaturesDto, { ...f.proof, identityChecked: 'false' })).rejects.toThrow();
    await expect(validate(AcceptServiceQuoteDto, { ...f.approval, consent: 'false' })).rejects.toThrow();
    await expect(validate(QuoteServiceDto, { ...quote, contract: { verified: true } })).rejects.toThrow();
    await expect(validate(PreviewDocumentContractDto, { quoteVersion: 1, profile: { ...profile, birthDate: '2001-02-29' } })).rejects.toThrow();
    await expect(validate(AcceptServiceQuoteDto, { ...f.approval, verification: f.proof })).rejects.toThrow();
    const { identityNumber, ...withoutNumber } = profile;
    await validate(PreviewDocumentContractDto, { quoteVersion: 1, profile: withoutNumber });
    await expect(validate(PreviewDocumentContractDto, { quoteVersion: 1, profile: { ...profile, identityNumber: 'X' } })).rejects.toThrow();
    expect(identityNumber).toBe('TEST-123');
  });
  it('writes the identity document type without a number when the app no longer collects it', async () => {
    const f = fixture();
    const { identityNumber, ...withoutNumber } = profile;
    const text = (await f.service.preview('case', 'owner', { quoteVersion: 1, profile: withoutNumber })).sections.map(s => s.body).join('\n');
    expect(text).toContain('Naissance le 01/01/1990 à Demo · Pièce d’identité : Test');
    expect(text).not.toContain(identityNumber);
    const legacy = (await f.service.preview('case', 'owner', { quoteVersion: 1, profile })).sections.map(s => s.body).join('\n');
    expect(legacy).toContain('Naissance le 01/01/1990 à Demo · Test n° TEST-123');
  });
});
