import { ValidationPipe } from '@nestjs/common';
import { validateDocumentQuoteDetails } from './document-quote.details';
import { QuoteServiceDto } from './pro-service.dto';
const quote = () => ({ currency: 'USD' as const, totalMinor: 10000, depositMinor: 1000,
  providerName: 'Test provider', description: 'Test documents only', validUntil: '2040-01-01T12:00:00Z',
  installments: [{ dueDate: '2040-02-01T12:00:00Z', amountMinor: 9000 }], retainedDocuments: [],
  costBreakdown: { documents: [{ code: 'carte-rose', amountMinor: 8500 }], feesMinor: 1500 },
  repaymentInstructions: 'Canal de test uniquement. Faire valider le versement.' });
describe('document quote financial details', () => {
  it('preserves old quotes and validates new itemization without recalculation', () => {
    const legacy = quote(); delete (legacy as any).costBreakdown; delete (legacy as any).repaymentInstructions;
    expect(() => validateDocumentQuoteDetails(legacy)).not.toThrow();
    const input = quote(), before = structuredClone(input);
    expect(() => validateDocumentQuoteDetails(input, ['carte-rose'])).not.toThrow();
    expect(input).toEqual(before);
  });
  it.each([
    { totalMinor: 10001 }, { repaymentInstructions: '' }, { repaymentInstructions: ' '.repeat(30) },
    { repaymentInstructions: 'a'.repeat(2001) }, { costBreakdown: null },
    { costBreakdown: { documents: [], feesMinor: 10000 } },
    { costBreakdown: { documents: [{ code: 'unknown', amountMinor: 8500 }], feesMinor: 1500 } },
    { costBreakdown: { documents: [{ code: 'carte-rose', amountMinor: -1 }], feesMinor: 10001 } },
    { costBreakdown: { documents: [{ code: 'carte-rose', amountMinor: 8500.5 }], feesMinor: 1499.5 } },
    { costBreakdown: { documents: [{ code: 'carte-rose', amountMinor: 4000 }, { code: 'carte-rose', amountMinor: 4500 }], feesMinor: 1500 } },
  ])('rejects invalid financial details %#', patch => {
    expect(() => validateDocumentQuoteDetails({ ...quote(), ...patch } as any, ['carte-rose'])).toThrow('Détail du devis');
  });
  it('requires exactly the requested documents and both optional fields together', () => {
    expect(() => validateDocumentQuoteDetails(quote(), ['nouveau-permis'])).toThrow();
    expect(() => validateDocumentQuoteDetails(quote(), ['carte-rose', 'nouveau-permis'])).toThrow();
    expect(() => validateDocumentQuoteDetails({ ...quote(), repaymentInstructions: undefined })).toThrow();
    expect(() => validateDocumentQuoteDetails({ ...quote(), costBreakdown: undefined })).toThrow();
  });
  it('HTTP validation keeps nested amounts and rejects unknown fields, decimals and null lines', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
    const parse = (body: unknown) => pipe.transform(body, { type: 'body', metatype: QuoteServiceDto });
    expect(await parse(quote())).toMatchObject(quote());
    for (const documents of [[{ code: 'carte-rose', amountMinor: 8500, label: 'Injected' }], [null], [{ code: 'carte-rose', amountMinor: 0.5 }]]) {
      await expect(parse({ ...quote(), costBreakdown: { documents, feesMinor: 1500 } })).rejects.toThrow();
    }
  });
});
