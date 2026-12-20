import { ValidationPipe } from '@nestjs/common';
import { defaultDocumentPacks } from './document-pack.defaults';
import { calculateDocumentPack } from './document-pack.calculation';
import {
  documentPriceRanges,
  estimateSelectedDocuments,
} from './document-pricing';
import {
  DocumentPricesQueryDto,
  EstimateDocumentsDto,
} from './document-pricing.dto';
import { DOCUMENT_PACK_CODES } from './document-pack.types';
import { ProServiceStore } from './pro-service.store';
import { ProServicesController } from './pro-services.controller';
import { ProServiceOffering } from './pro-service.entities';

describe('document-first indicative pricing', () => {
  it('returns each price and the total from the same tariff version, with missing prices explicit', () => {
    const config = defaultDocumentPacks();
    const selected = ['nouveau-permis', 'renouvellement-permis'];
    const estimate = estimateSelectedDocuments(config, selected, 'moto');
    expect(estimate.items).toEqual(documentPriceRanges(config, 'moto').items.filter(line => selected.includes(line.code)));
    expect(estimate.items[1].price).toBeNull();
    expect(estimate.financedTotal).toBeNull();
    expect(estimate.version).toBe(config.version);
  });
  it('uses existing tariffs, groups annex fees and never treats missing vehicle tariffs as zero', () => {
    const config = defaultDocumentPacks();
    const prices = documentPriceRanges(config);
    const price = (code: string) =>
      prices.items.find((item) => item.code === code)!.price;
    expect(price('nouveau-permis')).toEqual({ minMinor: 3850, maxMinor: 9900 });
    expect(price('controle-technique')).toEqual({
      minMinor: 3609,
      maxMinor: 8165,
    });
    expect(price('plaque-immatriculation')).toEqual({
      minMinor: 12800,
      maxMinor: 12800,
    });
    expect(price('renouvellement-permis')).toBeNull();
    expect(price('fiche-enregistrement')).toEqual({
      minMinor: 652,
      maxMinor: 652,
    });
    expect(prices).not.toHaveProperty('config');
    expect(prices).not.toHaveProperty('analysis');
  });
  it.each(DOCUMENT_PACK_CODES)(
    'reuses rounding and fees for the selected vehicle without disabling other tariffs: %s',
    (code) => {
      const config = defaultDocumentPacks();
      const pack = calculateDocumentPack(config, code);
      const documents = [...new Set(pack.documents.map((doc) => doc.code))];
      const estimate = estimateSelectedDocuments(config, documents, code);
      expect(estimate).toMatchObject({
        vehicleType: code,
        complete: true,
        missingCodes: [],
        knownDocuments: {
          minMinor: pack.capitalMinor,
          maxMinor: pack.capitalMinor,
        },
        financedTotal: { minMinor: pack.totalMinor, maxMinor: pack.totalMinor },
      });
    },
  );
  it('uses the exact vehicle price and does not borrow missing prices from another vehicle', () => {
    const config = defaultDocumentPacks();
    const amounts = [3850, 7150, 7150, 9900];
    DOCUMENT_PACK_CODES.forEach((vehicleType, index) => {
      const prices = documentPriceRanges(config, vehicleType);
      expect(prices.vehicleType).toBe(vehicleType);
      expect(
        prices.items.find((item) => item.code === 'nouveau-permis')?.price,
      ).toEqual({ minMinor: amounts[index], maxMinor: amounts[index] });
    });
    expect(
      estimateSelectedDocuments(config, ['taxe-stationnement'], 'moto'),
    ).toMatchObject({
      vehicleType: 'moto',
      complete: false,
      knownDocuments: null,
      financedTotal: null,
      missingCodes: ['taxe-stationnement'],
    });
    expect(
      estimateSelectedDocuments(config, ['controle-technique'], 'moto')
        .knownDocuments,
    ).toEqual({ minMinor: 3609, maxMinor: 3609 });
  });
  it('rejects disabled or invalid vehicle tariffs instead of silently showing an aggregate range', async () => {
    const config = defaultDocumentPacks();
    config.packs[0].enabled = false;
    for (const code of ['moto', 'truck']) {
      expect(() => documentPriceRanges(config, code as any)).toThrow(
        'Tarif indisponible',
      );
      expect(() =>
        estimateSelectedDocuments(config, ['nouveau-permis'], code as any),
      ).toThrow('Tarif indisponible');
    }
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    for (const vehicleType of ['truck', '', ['moto', 'taxi']]) {
      await expect(
        pipe.transform(
          { vehicleType },
          { type: 'query', metatype: DocumentPricesQueryDto },
        ),
      ).rejects.toThrow();
      await expect(
        pipe.transform(
          { vehicleType, documents: ['nouveau-permis'] },
          { type: 'body', metatype: EstimateDocumentsDto },
        ),
      ).rejects.toThrow();
    }
    await expect(
      pipe.transform(
        { vehicleType: 'taxi', documents: ['nouveau-permis'] },
        { type: 'body', metatype: EstimateDocumentsDto },
      ),
    ).resolves.toMatchObject({ vehicleType: 'taxi' });
  });
  it('estimates selected documents only and responds to admin configuration changes', () => {
    const config = defaultDocumentPacks();
    expect(estimateSelectedDocuments(config, ['nouveau-permis'])).toMatchObject(
      {
        knownDocuments: { minMinor: 3850, maxMinor: 9900 },
        financedTotal: { minMinor: 5413, maxMinor: 13919 },
        documents: ['nouveau-permis'],
      },
    );
    config.version = 2;
    config.packs[0].enabled = false;
    expect(estimateSelectedDocuments(config, ['nouveau-permis'])).toMatchObject(
      { version: 2, knownDocuments: { minMinor: 7150 } },
    );
  });
  it('marks partial and entirely unknown selections explicitly, including disabled tariffs', () => {
    const config = defaultDocumentPacks();
    expect(
      estimateSelectedDocuments(config, ['carte-rose', 'nouveau-permis']),
    ).toMatchObject({
      complete: false,
      missingCodes: ['carte-rose'],
      knownDocuments: { minMinor: 3850 },
      financedTotal: null,
    });
    expect(estimateSelectedDocuments(config, ['carte-rose'])).toMatchObject({
      knownDocuments: null,
      financedTotal: null,
    });
    config.packs.forEach((pack) => {
      pack.enabled = false;
    });
    expect(estimateSelectedDocuments(config, ['nouveau-permis'])).toMatchObject(
      { complete: false, knownDocuments: null },
    );
  });
  it('distinguishes an explicit zero tariff from an absent price', () => {
    const config = defaultDocumentPacks();
    config.packs.forEach((pack) => {
      pack.lines
        .filter((line) => line.code === 'nouveau-permis')
        .forEach((line) => {
          line.amountMinor = 0;
        });
    });
    expect(estimateSelectedDocuments(config, ['nouveau-permis'])).toMatchObject(
      {
        complete: true,
        knownDocuments: { minMinor: 0, maxMinor: 0 },
        financedTotal: { minMinor: 0, maxMinor: 0 },
      },
    );
  });
  it('validates selection bounds and rejects client-injected prices', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    for (const body of [
      { documents: [] },
      { documents: ['unknown'] },
      { documents: ['nouveau-permis', 'nouveau-permis'] },
      { documents: ['nouveau-permis'], totalMinor: 1 },
      { documents: 'nouveau-permis' },
    ]) {
      await expect(
        pipe.transform(body, { type: 'body', metatype: EstimateDocumentsDto }),
      ).rejects.toThrow();
    }
    await expect(
      pipe.transform(
        { documents: ['nouveau-permis'] },
        { type: 'body', metatype: EstimateDocumentsDto },
      ),
    ).resolves.toBeDefined();
    expect(() =>
      estimateSelectedDocuments(defaultDocumentPacks(), ['unknown']),
    ).toThrow();
  });
  it('public routes read only the configuration; closed offerings reject both reads', async () => {
    // No DB write/mutation API exists on this deliberately empty data source.
    const store = new ProServiceStore({} as any);
    const offering: ProServiceOffering = Object.assign(new ProServiceOffering(), {
      availability: 'open' as const,
    });
    jest
      .spyOn(store, 'documentPackConfig')
      .mockResolvedValue({ offering, config: defaultDocumentPacks() });
    const controller = new ProServicesController(
      store,
      undefined as any,
      undefined as any,
      undefined as any,
    );
    expect((await controller.documentPrices({})).items).toHaveLength(13);
    expect(
      (await controller.documentPrices({ vehicleType: 'moto' })).vehicleType,
    ).toBe('moto');
    expect(
      (
        await controller.documentEstimate({
          documents: ['nouveau-permis'],
          vehicleType: 'moto',
        })
      ).knownDocuments,
    ).toEqual({ minMinor: 3850, maxMinor: 3850 });
    expect(
      (await controller.documentEstimate({ documents: ['nouveau-permis'] }))
        .complete,
    ).toBe(true);
    offering.availability = 'paused';
    await expect(controller.documentPrices({})).rejects.toThrow(
      'indisponibles',
    );
    await expect(
      controller.documentEstimate({ documents: ['nouveau-permis'] }),
    ).rejects.toThrow('indisponibles');
  });
});
