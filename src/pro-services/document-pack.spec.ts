import { ValidationPipe } from '@nestjs/common';
import { defaultDocumentPacks } from './document-pack.defaults';
import { calculateDocumentPack, selectDocumentPack, validateDocumentPacks } from './document-pack.calculation';
import { UpdateDocumentPacksDto } from './document-pack.dto';
import { CreateServiceCaseDto } from './pro-service.dto';
import { normalizeServiceApplication, sameApplication } from './document-case.policy';
import { documentPackAnalysis } from './document-pack.analysis';
import { ProServiceConfiguration } from './pro-service.configuration';
import { ProServicesController } from './pro-services.controller';
import { ROLES_KEY } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';

describe('indicative document pack pricing', () => {
  const config = defaultDocumentPacks();
  it('reproduces the workbook internal sensitivity, including negative results at 15% defaults', () => {
    expect(documentPackAnalysis(config).map(row => [row.netAt10PercentDefaultMinor, row.netAt15PercentDefaultMinor]))
      .toEqual([[2306, -421], [3391, -94], [3952, 75], [6037, 705]]);
  });
  it('previews without a database write and restricts configuration/preview to super administrators', () => {
    const configuration = new ProServiceConfiguration(undefined as any);
    const result = configuration.previewDocumentPacks({ expectedVersion: 1, config });
    expect(result.items).toHaveLength(4); expect(result.analysis).toHaveLength(4);
    expect(Reflect.getMetadata(ROLES_KEY, ProServicesController.prototype.configureDocumentPacks)).toEqual([UserRole.SUPER_ADMIN]);
    expect(Reflect.getMetadata(ROLES_KEY, ProServicesController.prototype.previewDocumentPacks)).toEqual([UserRole.SUPER_ADMIN]);
    expect(Reflect.getMetadata(ROLES_KEY, ProServicesController.prototype.adminDocumentPacks)).toEqual([UserRole.ADMIN]);
  });
  it.each([
    ['moto', 55381, 4615, 4616], ['private-car', 70759, 5897, 5892],
    ['taxi', 78717, 6560, 6557], ['minibus', 108283, 9024, 9019],
  ])('reproduces workbook %s, reconciles cents and never makes a contract', (code, total, monthly, last) => {
    const result = calculateDocumentPack(config, String(code));
    expect(result).toMatchObject({ totalMinor: total, indicative: true, months: 12, currency: 'USD' });
    expect(result.installments).toEqual([...Array(11).fill(monthly), last]);
    expect(result.installments.reduce((sum, n) => sum + n, 0)).toBe(total);
    expect(result.capitalMinor + result.dossierFeeMinor + result.creditFeeMinor + result.taxMinor + result.roundingMinor).toBe(total);
    expect(result).not.toHaveProperty('netProfit'); expect(result).not.toHaveProperty('terms');
    expect(result).not.toHaveProperty('dueDate');
  });
  it('validates every active or disabled pack and bounds integer money/rates', () => {
    expect(() => validateDocumentPacks(config)).not.toThrow();
    for (const patch of [{ exchangeRateMinor: 0 }, { dossierRateBps: 0.1 }, { creditRateBps: -1 }, { taxRateBps: 10001 }, { packs: [] }])
      expect(() => validateDocumentPacks({ ...config, ...patch })).toThrow();
    const invalid = defaultDocumentPacks(); invalid.packs[0].lines[0].amountMinor = 1.5;
    expect(() => validateDocumentPacks(invalid)).toThrow();
    invalid.packs[0].lines[0].amountMinor = 1_000_000_000;
    expect(() => validateDocumentPacks(invalid)).toThrow('hors limites');
  });
  it('keeps low and large schedules positive integers with an exact sum', () => {
    for (const cents of [12, 18, 19, 50, 100, 1001, 99999999]) {
      const input = defaultDocumentPacks(); input.dossierRateBps = input.creditRateBps = input.taxRateBps = 0;
      input.packs[0].lines = [{ ...input.packs[0].lines[0], amountMinor: cents }];
      const quote = calculateDocumentPack(input, 'moto');
      expect(quote.installments.every(n => Number.isSafeInteger(n) && n > 0)).toBe(true);
      expect(quote.installments.reduce((a, b) => a + b)).toBe(cents);
    }
  });
  it('rejects stale/disabled selections and tampered document contents', () => {
    const estimate = calculateDocumentPack(config, 'moto'), documents = [...new Set(estimate.documents.map(d => d.code))];
    expect(selectDocumentPack(config, { code: 'moto', version: 1 }, documents)).toEqual(estimate);
    expect(() => selectDocumentPack(config, { code: 'moto', version: 2 }, documents)).toThrow('changé');
    expect(() => selectDocumentPack(config, { code: 'moto', version: 1 }, ['carte-rose'])).toThrow('correspondent');
    const disabled = defaultDocumentPacks(); disabled.packs[0].enabled = false;
    expect(() => selectDocumentPack(disabled, { code: 'moto', version: 1 }, documents)).toThrow('changé');
  });
  const application = { fullName: 'Test applicant', phone: '+0000000000', vehicleDescription: '', plate: '', documents: ['carte-rose'], description: '' };
  it('ignores server snapshots when comparing retries but never ignores removed/added selections', () => {
    const selected = { ...application, documentPack: { code: 'moto' as const, version: 1 } };
    expect(sameApplication(selected, application)).toBe(false);
    expect(sameApplication(application, selected)).toBe(false);
    const server = { ...selected, documentPackEstimate: calculateDocumentPack(config, 'moto') };
    expect(sameApplication(server, selected)).toBe(true);
    expect(normalizeServiceApplication('documents', server, true)).not.toHaveProperty('documentPackEstimate');
    expect(() => normalizeServiceApplication('equipment', selected, true)).toThrow('réservé');
  });
  it('rejects client prices/snapshots and unknown nested configuration fields at the DTO boundary', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
    const body = { contactConsent: true, serviceCode: 'documents', submissionKey: '00000000-0000-4000-8000-000000000001', application };
    await expect(pipe.transform({ ...body, application: { ...application, documentPackEstimate: { totalMinor: 1 } } }, { type: 'body', metatype: CreateServiceCaseDto })).rejects.toThrow();
    await expect(pipe.transform({ expectedVersion: 1, config }, { type: 'body', metatype: UpdateDocumentPacksDto })).resolves.toBeDefined();
    await expect(pipe.transform({ expectedVersion: 1, config: { ...config, legalValidated: true } }, { type: 'body', metatype: UpdateDocumentPacksDto })).rejects.toThrow();
    await expect(pipe.transform({ ...body, application: { ...application, documentPack: { code: 'moto', version: 1, totalMinor: 1 } } }, { type: 'body', metatype: CreateServiceCaseDto })).rejects.toThrow();
  });
});
