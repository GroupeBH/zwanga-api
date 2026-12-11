import {
  googleVitalDimension,
  googleVitalDimensions,
} from './google-vitals-dimensions';
import { googleVitals } from './google-vitals';
import { StoreBatch, StoreProviderError } from './store.types';

describe('Google Vitals dimensions (documented wire formats, synthetic fixtures)', () => {
  it('adds the required startType only to slow starts, including version requests', () => {
    expect(googleVitalDimensions('slowStartRateMetricSet', false)).toEqual([
      'startType',
    ]);
    expect(googleVitalDimensions('slowStartRateMetricSet', true)).toEqual([
      'versionCode',
      'startType',
    ]);
    expect(googleVitalDimensions('crashRateMetricSet', false)).toEqual([]);
    expect(googleVitalDimensions('anrRateMetricSet', true)).toEqual([
      'versionCode',
    ]);
  });
  it.each(['int64Value', 'stringValue'])(
    'accepts a numeric version in %s, without using valueLabel',
    (field) => {
      expect(
        googleVitalDimension(
          [{ dimension: 'versionCode', [field]: '182', valueLabel: '1.0.20' }],
          ['versionCode'],
        ),
      ).toBe('{"version":"182"}');
    },
  );
  it('preserves the exact int64 string without rounding', () => {
    expect(
      googleVitalDimension(
        [{ dimension: 'versionCode', int64Value: '9223372036854775807' }],
        ['versionCode'],
      ),
    ).toBe('{"version":"9223372036854775807"}');
  });
  it.each(['COLD', 'WARM', 'HOT'])(
    'retains %s independently of provider dimension order',
    (startType) => {
      const dims = [
        { dimension: 'startType', stringValue: startType },
        { dimension: 'versionCode', stringValue: '182' },
      ];
      const expected = ['versionCode', 'startType'];
      expect(googleVitalDimension(dims, expected)).toBe(
        JSON.stringify({ version: '182', startType }),
      );
      expect(googleVitalDimension([...dims].reverse(), expected)).toBe(
        googleVitalDimension(dims, expected),
      );
    },
  );
  it.each([
    { int64Value: '182', stringValue: '183' },
    { int64Value: '182', stringValue: null },
    { int64Value: null },
    { int64Value: 182 },
    { stringValue: 9007199254740992 },
    { stringValue: '-1' },
    { stringValue: '01' },
    { stringValue: '' },
    { stringValue: ' 182 ' },
    { stringValue: '1e3' },
    { stringValue: '1.0' },
    { stringValue: 'NaN' },
    { stringValue: '9223372036854775808' },
    { valueLabel: '182' },
  ])('rejects malformed/ambiguous versions: %j', (value) => {
    expect(() =>
      googleVitalDimension(
        [{ dimension: 'versionCode', ...value }],
        ['versionCode'],
      ),
    ).toThrow('INVALID_PROVIDER_RESPONSE');
  });
  it.each([
    null,
    {},
    [null],
    ['COLD'],
    [],
    [{ dimension: 'startType', stringValue: 'cold' }],
    [{ dimension: 'startType', stringValue: 'OTHER' }],
    [{ dimension: 'startType', int64Value: '1' }],
    [{ dimension: 'startType', stringValue: 'COLD', int64Value: '1' }],
    [{ dimension: 'unknown', stringValue: 'COLD' }],
    [
      { dimension: 'startType', stringValue: 'COLD' },
      { dimension: 'startType', stringValue: 'HOT' },
    ],
  ])('rejects wrong or missing start dimensions: %j', (value) => {
    expect(() => googleVitalDimension(value, ['startType'])).toThrow(
      'INVALID_PROVIDER_RESPONSE',
    );
  });
  it('rejects duplicates instead of overlooking a missing requested dimension', () => {
    expect(() =>
      googleVitalDimension(
        [
          { dimension: 'versionCode', int64Value: '182' },
          { dimension: 'versionCode', int64Value: '183' },
        ],
        ['versionCode', 'startType'],
      ),
    ).toThrow('INVALID_PROVIDER_RESPONSE');
  });
  it('keeps dimensionless datasets dimensionless and never leaks rejected values', () => {
    expect(googleVitalDimension(undefined, [])).toBe('{}');
    expect(googleVitalDimension([], [])).toBe('{}');
    expect(() =>
      googleVitalDimension(
        [{ dimension: 'secret-fixture', stringValue: 'private-fixture' }],
        [],
      ),
    ).toThrow(new StoreProviderError('INVALID_PROVIDER_RESPONSE'));
  });
});

const range = { from: '2026-11-01', to: '2026-11-02' };
const startTime = { year: 2026, month: 11, day: 1 };
async function run(
  override: (url: string, options: any) => unknown = () => undefined,
) {
  const api = jest.fn(async (url: string, _token: string, options: any) => {
    const custom = override(url, options);
    if (custom !== undefined) return custom;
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
          startTime,
          dimensions: options.data.dimensions.map((dimension: string) => ({
            dimension,
            stringValue: dimension === 'startType' ? 'COLD' : '182',
          })),
          metrics: options.data.metrics.map((metric: string) => ({
            metric,
            decimalValue: { value: '0.25' },
          })),
        },
      ],
    };
  });
  const batches: StoreBatch[] = [];
  for await (const batch of googleVitals(
    { google: async () => 'fixture' } as any,
    { api } as any,
    'com.example',
    range,
    new AbortController().signal,
  ))
    batches.push(batch);
  return { api, batches };
}

describe('Google Vitals import regressions (no provider calls)', () => {
  it('sends startType and keeps all three same-day rates separate across pages', async () => {
    const { api, batches } = await run((url, options) => {
      if (!url.endsWith('slowStartRateMetricSet:query')) return;
      expect(options.data.dimensions).toContain('startType');
      const types = options.data.pageToken ? ['HOT'] : ['COLD', 'WARM'];
      return {
        rows: types.map((startType) => ({
          startTime,
          dimensions: options.data.dimensions.map((dimension: string) => ({
            dimension,
            stringValue: dimension === 'startType' ? startType : '182',
          })),
          metrics: [{ metric: 'slowStartRate', decimalValue: { value: '2' } }],
        })),
        ...(options.data.pageToken ? {} : { nextPageToken: 'next' }),
      };
    });
    expect(batches).toHaveLength(12);
    expect(batches.every((b) => !b.sourceError)).toBe(true);
    for (const byVersion of [false, true]) {
      const dataset =
        'slowStartRateMetricSet' + (byVersion ? '_by_version' : '');
      const batch = batches.find(
        (b) => b.partitions?.[0]?.dataset === dataset,
      )!;
      expect(batch.partitions).toHaveLength(1);
      expect(
        batch.partitions![0].points.map((p) => JSON.parse(p.dimension)),
      ).toEqual(
        ['COLD', 'WARM', 'HOT'].map((startType) => ({
          ...(byVersion ? { version: '182' } : {}),
          startType,
        })),
      );
      expect(batch.partitions![0].points.map((p) => p.value)).toEqual([
        2, 2, 2,
      ]);
      expect(batch.items![0].content.breakdown).toBe(
        byVersion ? 'version_start_type' : 'start_type',
      );
    }
    expect(
      api.mock.calls.filter(([url]) =>
        url.endsWith('slowStartRateMetricSet:query'),
      ),
    ).toHaveLength(4);
  });
  it('accepts string-valued versions for crash, ANR and wakelock datasets', async () => {
    const { batches } = await run();
    for (const set of [
      'crashRateMetricSet',
      'anrRateMetricSet',
      'stuckBackgroundWakelockRateMetricSet',
    ]) {
      const batch = batches.find(
        (b) => b.partitions?.[0]?.dataset === set + '_by_version',
      );
      expect(batch?.partitions![0].points[0].dimension).toBe(
        '{"version":"182"}',
      );
    }
    expect(batches.every((b) => !b.sourceError)).toBe(true);
  });
  it('detects duplicate tuples across pages even if the wire order or representation changes', async () => {
    const { batches } = await run((url, options) => {
      if (
        !url.endsWith('slowStartRateMetricSet:query') ||
        !options.data.dimensions.includes('versionCode')
      )
        return;
      const dims = options.data.pageToken
        ? [
            { dimension: 'startType', stringValue: 'COLD' },
            { dimension: 'versionCode', int64Value: '182' },
          ]
        : [
            { dimension: 'versionCode', stringValue: '182' },
            { dimension: 'startType', stringValue: 'COLD' },
          ];
      return {
        rows: [
          {
            startTime,
            dimensions: dims,
            metrics: [
              { metric: 'slowStartRate', decimalValue: { value: '2' } },
            ],
          },
        ],
        ...(options.data.pageToken ? {} : { nextPageToken: 'next' }),
      };
    });
    const bad = batches.find(
      (b) => b.items?.[0].externalId === 'slowStartRateMetricSet_by_version',
    )!;
    expect(bad.sourceError?.code).toBe('PROVIDER_DUPLICATE_ROW');
    expect(bad.partitions).toBeUndefined();
    expect(batches.at(-1)?.partitions).toHaveLength(1);
  });
  it('does not publish the first page if a later page is invalid', async () => {
    const { batches } = await run((url, options) => {
      if (!url.endsWith('slowStartRateMetricSet:query')) return;
      return {
        rows: [
          {
            startTime,
            dimensions: options.data.dimensions.map((dimension: string) => ({
              dimension,
              stringValue:
                dimension === 'startType'
                  ? options.data.pageToken
                    ? 'INVALID'
                    : 'COLD'
                  : '182',
            })),
            metrics: [
              { metric: 'slowStartRate', decimalValue: { value: '1' } },
            ],
          },
        ],
        ...(options.data.pageToken ? {} : { nextPageToken: 'next' }),
      };
    });
    const bad = batches.filter((b) =>
      b.items?.[0].externalId.startsWith('slowStartRateMetricSet'),
    );
    expect(bad).toHaveLength(2);
    expect(
      bad.every(
        (b) =>
          !b.partitions && b.sourceError?.code === 'INVALID_PROVIDER_RESPONSE',
      ),
    ).toBe(true);
  });
  it('keeps a rendering permission refusal visible while preserving other sources', async () => {
    const { api, batches } = await run((url) => {
      if (url.endsWith('/slowRenderingRateMetricSet'))
        throw new StoreProviderError('PROVIDER_PERMISSION_DENIED');
    });
    const denied = batches.find(
      (b) => b.items?.[0].externalId === 'slowRenderingRateMetricSet',
    )!;
    expect(denied.sourceError).toMatchObject({
      code: 'PROVIDER_PERMISSION_DENIED',
      retryable: false,
    });
    expect(denied.partitions).toBeUndefined();
    expect(batches.filter((b) => b.partitions?.length)).toHaveLength(10);
    expect(
      api.mock.calls.some(([url]) =>
        url.endsWith('slowRenderingRateMetricSet:query'),
      ),
    ).toBe(false);
  });
});
