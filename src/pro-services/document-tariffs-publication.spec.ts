import { ProServiceConfiguration } from './pro-service.configuration';
import { ProServiceStore } from './pro-service.store';
import { ProServiceEvent, ProServiceOffering } from './pro-service.entities';
import { defaultDocumentPacks } from './document-pack.defaults';
import { calculateDocumentPack } from './document-pack.calculation';

/** Real configuration/store/calculation path; persistence is isolated in memory. */
function fixture() {
  const offering = { code: 'documents', availability: 'open', documentPackConfig: defaultDocumentPacks() };
  const chain = { addSelect: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(), getOne: jest.fn(async () => structuredClone(offering)) };
  const manager = { getRepository: jest.fn(() => ({ createQueryBuilder: () => chain })),
    save: jest.fn(async (value) => { offering.documentPackConfig = structuredClone(value.documentPackConfig); return value; }) };
  const store = new ProServiceStore({ manager, transaction: async work => work(manager) } as never);
  const audit = jest.spyOn(store, 'audit').mockResolvedValue(new ProServiceEvent());
  return { offering, chain, manager, audit, store, service: new ProServiceConfiguration(store) };
}

describe('admin tariff publication to mobile document estimates', () => {
  it('adds a missing price and edits an existing price, then exposes their selected-vehicle sum without altering historical estimates', async () => {
    const f = fixture();
    const oldSnapshot = calculateDocumentPack(f.offering.documentPackConfig, 'moto');
    const snapshotCopy = structuredClone(oldSnapshot);
    const selection = ['assurance-auto', 'carte-rose'];
    expect(await f.store.documentEstimate(selection, 'moto')).toMatchObject({ complete: false, financedTotal: null, missingCodes: ['carte-rose'] });
    const config = structuredClone(f.offering.documentPackConfig);
    config.packs[0].lines.find(line => line.code === 'assurance-auto')!.amountMinor = 10000;
    config.packs[0].lines.push({ code: 'carte-rose', label: 'Carte rose', amountMinor: 4600000, currency: 'CDF', annual: false, note: '' });
    const preview = f.service.previewDocumentPacks({ expectedVersion: 1, config });
    expect(preview.version).toBe(1);
    expect(f.manager.save).not.toHaveBeenCalled();
    expect((await f.store.documentEstimate(selection, 'moto')).complete).toBe(false);
    const published = await f.service.updateDocumentPacks('test-admin', { expectedVersion: 1, config });
    expect(published.version).toBe(2);
    expect(f.chain.setLock).toHaveBeenCalledWith('pessimistic_write');
    expect(f.audit).toHaveBeenCalledWith(f.manager, null, 'test-admin', 'document_packs_updated', expect.any(Object));
    expect(f.manager.getRepository).toHaveBeenCalledWith(ProServiceOffering);
    expect(f.manager.save).toHaveBeenCalledTimes(1);
    const prices = await f.store.documentPrices('moto');
    expect(prices.version).toBe(2);
    expect(prices.items.find(row => row.code === 'carte-rose')?.price).toEqual({ minMinor: 2000, maxMinor: 2000 });
    expect(await f.store.documentEstimate(selection, 'moto')).toMatchObject({ version: 2, complete: true, missingCodes: [],
      knownDocuments: { minMinor: 12000, maxMinor: 12000 }, financedTotal: { minMinor: 16872, maxMinor: 16872 } });
    expect((await f.store.documentEstimate(selection, 'taxi')).complete).toBe(false);
    expect(oldSnapshot).toEqual(snapshotCopy);
    expect(await f.store.documentEstimate(['carte-rose'], 'moto')).toMatchObject({ knownDocuments: { minMinor: 2000, maxMinor: 2000 } });
  });

  it('rejects a stale publication rather than overwriting a newer price', async () => {
    const f = fixture(), config = structuredClone(f.offering.documentPackConfig);
    await f.service.updateDocumentPacks('test-admin', { expectedVersion: 1, config });
    const published = structuredClone(f.offering.documentPackConfig);
    config.packs[0].lines[0].amountMinor += 100;
    await expect(f.service.updateDocumentPacks('other-test-admin', { expectedVersion: 1, config })).rejects.toThrow('changé');
    expect(f.manager.save).toHaveBeenCalledTimes(1);
    expect(f.offering.documentPackConfig).toEqual(published);
  });

  it('never publishes invalid prices and hides estimates when the service or vehicle is disabled', async () => {
    const f = fixture(), config = structuredClone(f.offering.documentPackConfig);
    config.packs[0].lines[0].amountMinor = -1;
    expect(() => f.service.updateDocumentPacks('test-admin', { expectedVersion: 1, config })).toThrow();
    expect(f.manager.save).not.toHaveBeenCalled();
    f.offering.documentPackConfig.packs[0].enabled = false;
    await expect(f.store.documentPrices('moto')).rejects.toThrow('indisponible');
    f.offering.availability = 'paused';
    await expect(f.store.documentEstimate(['assurance-auto'], 'taxi')).rejects.toThrow('indisponibles');
  });
});
