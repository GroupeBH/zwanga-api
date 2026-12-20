import { ConfigService } from '@nestjs/config';
import { googleVitals, GOOGLE_VITAL_SETS } from './google-vitals';
import { appleCrashFeedback, appleTerritories } from './apple-diagnostics';
import { AppleStoreProvider } from './apple-store.provider';
import { StoreConfig } from './store.config';
import { StoreProviderError, StoreBatch } from './store.types';
import { StoreScheduler } from './store.scheduler';
import { StoreWorker } from './store.worker';
import { StoreService } from './store.service';

const range = { from: '2026-11-01', to: '2026-11-02' };
const signal = () => new AbortController().signal;
async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const row of source) result.push(row);
  return result;
}
function googleApi(override?: (url: string, options: any) => unknown) {
  return jest.fn(async (url: string, _token: string, options: any) => {
    const replaced = override?.(url, options);
    if (replaced !== undefined) return replaced;
    if (!url.endsWith(':query'))
      return {
        freshnessInfo: {
          freshnesses: [
            {
              aggregationPeriod: 'DAILY',
              latestEndTime: { year: 2026, month: 11, day: 3 },
            },
          ],
        },
      };
    return {
      rows: [
        {
          startTime: { year: 2026, month: 11, day: 1 },
          dimensions: options.data.dimensions.map((dimension: string) =>
            dimension === 'startType'
              ? { dimension, stringValue: 'COLD' }
              : { dimension, int64Value: '182' },
          ),
          metrics: options.data.metrics.map((metric) => ({
            metric,
            decimalValue: { value: '0.25' },
          })),
        },
      ],
    };
  });
}

describe('Google performance imports (isolated provider responses)', () => {
  it('imports all six sets into independent global/version partitions', async () => {
    const api = googleApi();
    const batches = await collect(
      googleVitals(
        { google: async () => 'test-token' } as any,
        { api } as any,
        'com.example',
        range,
        signal(),
      ),
    );
    expect(batches).toHaveLength(12);
    expect(
      batches.flatMap((b) => b.partitions ?? []).map((p) => p.dataset),
    ).toEqual(GOOGLE_VITAL_SETS.flatMap((s) => [s.set, `${s.set}_by_version`]));
    expect(batches[0].partitions![0].points[0].dimension).toBe('{}');
    expect(batches[1].partitions![0].points[0].dimension).toBe(
      '{"version":"182"}',
    );
    expect(api).toHaveBeenCalledTimes(18);
  });
  it('collects complete version pages before publishing a daily partition', async () => {
    const api = googleApi((url, options) => {
      if (
        !url.endsWith('crashRateMetricSet:query') ||
        !options.data.dimensions.length
      )
        return;
      return {
        rows: [
          {
            startTime: { year: 2026, month: 11, day: 1 },
            dimensions: [
              {
                dimension: 'versionCode',
                int64Value: options.data.pageToken ? '183' : '182',
              },
            ],
            metrics: [{ metric: 'crashRate', decimalValue: { value: '1' } }],
          },
        ],
        ...(options.data.pageToken ? {} : { nextPageToken: 'page-2' }),
      };
    });
    const batches = await collect(
      googleVitals(
        { google: async () => 'test-token' } as any,
        { api } as any,
        'com.example',
        range,
        signal(),
      ),
    );
    expect(batches[1].partitions).toHaveLength(1);
    expect(batches[1].partitions![0].points).toHaveLength(2);
  });
  it('does not replace a day with duplicate or partial pages; other sources survive', async () => {
    const api = googleApi((url, options) => {
      if (!url.endsWith('crashRateMetricSet:query')) return;
      return {
        rows: [
          {
            startTime: { year: 2026, month: 11, day: 1 },
            dimensions: options.data.dimensions.length
              ? [{ dimension: 'versionCode', int64Value: '182' }]
              : [],
            metrics: [{ metric: 'crashRate', decimalValue: { value: '1' } }],
          },
        ],
        nextPageToken: 'repeated',
      };
    });
    const batches = await collect(
      googleVitals(
        { google: async () => 'test-token' } as any,
        { api } as any,
        'com.example',
        range,
        signal(),
      ),
    );
    expect(batches[0].partitions).toBeUndefined();
    expect(batches[0].sourceError?.code).toBe('PROVIDER_DUPLICATE_ROW');
    expect(batches.at(-1)?.partitions?.length).toBe(1);
  });
  it('reports unavailable sets and invalid rates without dropping other sets', async () => {
    const api = googleApi((url) => {
      if (url.endsWith('/crashRateMetricSet'))
        throw new StoreProviderError('PROVIDER_PERMISSION_DENIED');
      if (url.endsWith('anrRateMetricSet:query'))
        return {
          rows: [
            {
              startTime: { year: 2026, month: 11, day: 1 },
              metrics: [{ metric: 'anrRate', decimalValue: { value: 'NaN' } }],
            },
          ],
        };
    });
    const batches = await collect(
      googleVitals(
        { google: async () => 'test-token' } as any,
        { api } as any,
        'com.example',
        range,
        signal(),
      ),
    );
    expect(batches[0].sourceError?.code).toBe('PROVIDER_PERMISSION_DENIED');
    expect(batches[1].sourceError?.code).toBe('INVALID_PROVIDER_RESPONSE');
    expect(
      batches.some(
        (b) => b.partitions?.[0].dataset === 'slowStartRateMetricSet',
      ),
    ).toBe(true);
  });
  it('never represents an empty response as zero and aborts on cancellation', async () => {
    const api = googleApi((url) =>
      url.endsWith(':query') ? { rows: [] } : undefined,
    );
    const batches = await collect(
      googleVitals(
        { google: async () => '' } as any,
        { api } as any,
        'com.example',
        range,
        signal(),
      ),
    );
    expect(
      batches.every(
        (b) =>
          !b.partitions?.length && b.items?.[0].content.state === 'unavailable',
      ),
    ).toBe(true);
    const controller = new AbortController();
    controller.abort();
    await expect(
      collect(
        googleVitals(
          { google: async () => '' } as any,
          {
            api: async () => {
              throw new StoreProviderError('SYNC_DEADLINE_EXCEEDED');
            },
          } as any,
          'com.example',
          range,
          controller.signal,
        ),
      ),
    ).rejects.toThrow('SYNC_DEADLINE_EXCEEDED');
  });
});

describe('Apple technical feedback and requests', () => {
  it.each([true, false])(
    'territory enrichment is optional and recovers its diagnostic (%s)',
    async (allowed) => {
      const api = jest.fn(async (url: string) => {
        if (url.endsWith('/apps/123'))
          return { data: { attributes: { name: 'Test' } } };
        if (url.endsWith('/appAvailabilityV2')) {
          if (!allowed)
            throw new StoreProviderError('PROVIDER_PERMISSION_DENIED');
          return { data: { id: 'availability' } };
        }
        if (
          url.includes(
            '/v2/appAvailabilities/availability/territoryAvailabilities',
          )
        )
          return {
            data: [
              {
                attributes: { available: true },
                relationships: { territory: { data: { id: 'COD' } } },
              },
            ],
          };
        if (url.endsWith('/appStoreVersions'))
          return {
            data: [
              {
                id: 'release',
                attributes: {
                  versionString: '1.0',
                  appStoreState: 'READY_FOR_SALE',
                },
              },
            ],
          };
        return { data: [] };
      });
      const apple = new AppleStoreProvider(
        { apple: () => '' } as any,
        { api } as any,
        {} as any,
      );
      const batches = await collect(
        apple.sync('123', 'catalog', range, signal(), new Set()),
      );
      const records = batches.flatMap((b) => b.items ?? []);
      expect(
        records.find((r) => r.externalId === 'release')?.content
          .territoryAvailability,
      ).toEqual(
        allowed
          ? [
              {
                territory: 'COD',
                available: true,
                preOrderEnabled: null,
                releaseDate: null,
              },
            ]
          : null,
      );
      expect(
        records.find((r) => r.externalId === 'apple.territories.capability')
          ?.content.state,
      ).toBe(allowed ? 'available' : 'unavailable');
      expect(batches.some((b) => b.sourceError)).toBe(false);
    },
  );
  it('imports dated feedback with build/device metadata, excluding tester identity and raw logs', async () => {
    const pages = jest.fn(async function* (_path: string, _params: unknown) {
      yield {
        data: [
          {
            id: 'feedback-1',
            attributes: {
              createdDate: '2026-11-02T10:00:00Z',
              deviceModel: 'iPhone17,1',
              osVersion: '18.5',
              email: 'private@example.invalid',
              comment: 'private comment',
              crashLog: 'private log',
              appUptimeInMilliseconds: 0,
            },
            relationships: {
              build: { data: { id: 'build-1' } },
              tester: { data: { id: 'private tester' } },
            },
          },
        ],
        included: [
          { type: 'builds', id: 'build-1', attributes: { version: '182' } },
        ],
      };
      yield {
        data: [
          { id: 'old', attributes: { createdDate: '2026-10-31T00:00:00Z' } },
        ],
      };
      throw Error('Must not read older pages');
    });
    const batches = await collect(appleCrashFeedback('123', range, pages));
    expect(batches[0].items![0]).toMatchObject({
      externalId: 'beta-crash:feedback-1',
      content: {
        version: '182',
        deviceModel: 'iPhone17,1',
        appUptimeInMilliseconds: 0,
      },
    });
    expect(JSON.stringify(batches)).not.toMatch(/private/);
    expect(batches.at(-1)?.items?.[0].content.count).toBe(1);
    expect(pages.mock.calls[0][0]).toBe(
      '/apps/123/betaFeedbackCrashSubmissions',
    );
    expect(JSON.stringify(pages.mock.calls[0][1])).not.toMatch(
      /email|tester|comment|crashLog/,
    );
  });
  it('keeps unknown availability nullable and projects only territory fields', () => {
    expect(
      appleTerritories([
        {
          attributes: { available: true, private: 'x' },
          relationships: { territory: { data: { id: 'COD' } } },
        },
      ]),
    ).toEqual([
      {
        territory: 'COD',
        available: true,
        preOrderEnabled: null,
        releaseDate: null,
      },
    ]);
  });
  it.each(['ONGOING', 'ONE_TIME_SNAPSHOT'] as const)(
    'reuses an active %s request, ignoring other or stopped requests',
    async (accessType) => {
      const api = jest.fn(async (_url: string, _token: string, opts: any) =>
        opts.method === 'POST'
          ? {}
          : {
              data: [
                {
                  id: 'a',
                  attributes: { accessType, stoppedDueToInactivity: false },
                },
              ],
            },
      );
      const apple = new AppleStoreProvider(
        { apple: () => 'test-token' } as any,
        { api } as any,
        {} as any,
      );
      await apple.requestAnalytics('123', signal(), accessType);
      expect(api).toHaveBeenCalledTimes(1);
    },
  );
  it('creates a snapshot explicitly instead of reusing ONGOING or stopped requests', async () => {
    const api = jest.fn(async (_url: string, _token: string, opts: any) =>
      opts.method === 'POST'
        ? {}
        : {
            data: [
              { id: 'a', attributes: { accessType: 'ONGOING' } },
              {
                id: 'b',
                attributes: {
                  accessType: 'ONE_TIME_SNAPSHOT',
                  stoppedDueToInactivity: true,
                },
              },
            ],
          },
    );
    const apple = new AppleStoreProvider(
      { apple: () => 'test-token' } as any,
      { api } as any,
      {} as any,
    );
    await apple.requestAnalytics('123', signal(), 'ONE_TIME_SNAPSHOT');
    expect(api.mock.calls[1][2].data.data.attributes.accessType).toBe(
      'ONE_TIME_SNAPSHOT',
    );
  });
  it('keeps TestFlight and perf data when generated analytics reports are absent', async () => {
    const api = jest.fn(async (url: string) => {
      if (url.endsWith('/perfPowerMetrics')) return { productData: [] };
      if (url.endsWith('/betaFeedbackCrashSubmissions')) return { data: [] };
      if (url.endsWith('/analyticsReportRequests')) return { data: [] };
      throw Error('Unexpected provider call');
    });
    const apple = new AppleStoreProvider(
      { apple: () => '' } as any,
      { api } as any,
      new StoreConfig(new ConfigService()),
    );
    const batches = await collect(
      apple.sync('123', 'vitals', range, signal(), new Set()),
    );
    expect(
      batches.flatMap((b) => b.items ?? []).map((i) => i.externalId),
    ).toEqual([
      'apple.power_performance',
      'apple.beta_crashes.capability',
      'apple.crash_analytics.capability',
    ]);
    expect(batches.at(-1)?.sourceError).toBeDefined();
  });
});

describe('Store execution boundaries', () => {
  it.each([true, false])(
    'runs API fallback only when BullMQ is disabled (%s)',
    async (enabled) => {
      const worker = { schedule: jest.fn(), tick: jest.fn() };
      await new StoreScheduler(
        new ConfigService({ BULLMQ_ENABLED: String(enabled) }),
        worker as any,
      ).tick();
      expect(worker.schedule).toHaveBeenCalledTimes(enabled ? 0 : 1);
      expect(worker.tick).toHaveBeenCalledTimes(enabled ? 0 : 1);
    },
  );
  it('saves successful batches but finishes with an explicit partial-import error', async () => {
    const repository = { apply: jest.fn(), finish: jest.fn() };
    const google = {
      async *sync(): AsyncGenerator<StoreBatch> {
        yield { items: [] };
        yield {
          items: [{ kind: 'performance', externalId: 'slowStartRateMetricSet', content: {} }],
          sourceError: {
            code: 'PROVIDER_RATE_LIMITED',
            retryable: true,
            retryAfterSeconds: 120,
          },
        };
        yield { items: [] };
      },
    };
    const worker = new StoreWorker(
      {} as any,
      repository as any,
      google as any,
      {} as any,
      {} as any,
    );
    await (worker as any).run(
      {
        id: 'test-job',
        platform: 'google',
        task: 'vitals',
        appId: 'com.example',
        input: range,
      },
      new AbortController(),
      'bullmq',
    );
    expect(repository.apply).toHaveBeenCalledTimes(3);
    expect(repository.finish.mock.calls[0][2]).toEqual({
      executor: 'bullmq',
      issues: [{ source: 'slowStartRateMetricSet', code: 'PROVIDER_RATE_LIMITED' }],
    });
    expect(repository.finish.mock.calls[0][1]).toMatchObject({
      code: 'STORE_PARTIAL_IMPORT',
      retryable: true,
      retryAfterSeconds: 120,
    });
  });
  it.each([undefined, '182'])(
    'does not add global and per-version rates to dashboard totals (%s)',
    async (version) => {
      const builders: any[] = [];
      const db = {
        getRepository: () => ({
          find: async () => [],
          createQueryBuilder: () => {
            const qb: any = new Proxy(
              {
                andWhere: jest.fn().mockImplementation(() => qb),
                getRawMany: async () => [],
                getMany: async () => [],
              },
              {
                get: (target, key) =>
                  key === 'then'
                    ? undefined
                    : key in target
                      ? target[key]
                      : () => qb,
              },
            );
            builders.push(qb);
            return qb;
          },
        }),
        transaction: async (fn: any) => fn({ query: async () => [] }),
        query: async () => [],
      };
      const service = new StoreService(
        new StoreConfig(
          new ConfigService({ STORE_MANAGEMENT_ENABLED: 'true' }),
        ),
        { db } as any,
        { get: async () => null, set: async () => {} } as any,
      );
      await service.dashboard({ ...range, version } as any);
      expect(builders[0].andWhere).toHaveBeenCalledWith(
        version
          ? "(m.platform<>'google' OR m.dataset NOT LIKE '%MetricSet')"
          : "(m.platform<>'google' OR m.dataset NOT LIKE '%MetricSet_by_version')",
      );
      expect(builders[0].andWhere).toHaveBeenCalledWith(
        'm.metric <> :dimensionedRate',
        { dimensionedRate: 'google.slowStartRate' },
      );
    },
  );
});
