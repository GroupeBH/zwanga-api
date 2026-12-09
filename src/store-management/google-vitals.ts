import type { StoreAuth } from './store.auth';
import type { StoreHttp } from './store.http';
import { sourceFailure } from './store-source-status';
import {
  day,
  identifier,
  list,
  object,
  StoreBatch,
  StorePartition,
  StoreProviderError,
  StoreRange,
} from './store.types';

/** Provider names, not UI labels. Rates must never be summed across versions/days. */
export const GOOGLE_VITAL_SETS = [
  {
    set: 'crashRateMetricSet',
    metrics: ['crashRate', 'userPerceivedCrashRate'],
  },
  { set: 'anrRateMetricSet', metrics: ['anrRate', 'userPerceivedAnrRate'] },
  { set: 'slowStartRateMetricSet', metrics: ['slowStartRate'] },
  {
    set: 'slowRenderingRateMetricSet',
    metrics: ['slowRenderingRate20Fps', 'slowRenderingRate30Fps'],
  },
  { set: 'excessiveWakeupRateMetricSet', metrics: ['excessiveWakeupRate'] },
  {
    set: 'stuckBackgroundWakelockRateMetricSet',
    metrics: ['stuckBgWakelockRate'],
  },
] as const;

const asDate = (value: string) => ({
  year: +value.slice(0, 4),
  month: +value.slice(5, 7),
  day: +value.slice(8, 10),
  timeZone: { id: 'America/Los_Angeles' },
});
function dateOf(value: any) {
  const result = `${value?.year}-${String(value?.month).padStart(2, '0')}-${String(value?.day).padStart(2, '0')}`;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
    !Number.isFinite(Date.parse(result)) ||
    day(new Date(result)) !== result
  )
    throw new StoreProviderError('INVALID_PROVIDER_RESPONSE');
  return result;
}

export async function* googleVitals(
  auth: StoreAuth,
  http: StoreHttp,
  app: string,
  range: StoreRange,
  signal: AbortSignal,
): AsyncGenerator<StoreBatch> {
  const token = await auth.google('reporting');
  for (const { set, metrics } of GOOGLE_VITAL_SETS) {
    const url = `https://playdeveloperreporting.googleapis.com/v1beta1/apps/${identifier(app)}/${set}`;
    try {
      const info = object(await http.api(url, token, { signal }));
      const fresh = list(info.freshnessInfo?.freshnesses ?? []).find(
        (f) => f.aggregationPeriod === 'DAILY',
      )?.latestEndTime;
      if (!fresh) throw new StoreProviderError('VITALS_NOT_YET_AVAILABLE');
      const latest = dateOf(fresh);
      const end = [
        latest,
        day(new Date(Date.parse(range.to) + 86400000)),
      ].sort()[0];
      if (end <= range.from)
        throw new StoreProviderError('VITALS_NOT_YET_AVAILABLE');
      // Separate datasets: importing breakdowns must not inflate the global rate.
      for (const byVersion of [false, true]) {
        const dataset = set + (byVersion ? '_by_version' : '');
        try {
          const partitions = new Map<string, StorePartition>();
          const seenRows = new Set<string>(),
            tokens = new Set<string>();
          let pageToken: string | undefined;
          let count = 0;
          for (let page = 0; page < 20; page++) {
            const result = object(
              await http.api(`${url}:query`, token, {
                method: 'POST',
                signal,
                data: {
                  timelineSpec: {
                    aggregationPeriod: 'DAILY',
                    startTime: asDate(range.from),
                    endTime: asDate(end),
                  },
                  metrics: [...metrics],
                  dimensions: byVersion ? ['versionCode'] : [],
                  pageSize: 1000,
                  ...(pageToken ? { pageToken } : {}),
                },
              }),
            );
            for (const row of list(result.rows ?? [])) {
              if (++count > 20000)
                throw new StoreProviderError('REPORT_TOO_LARGE');
              const date = dateOf(row.startTime);
              if (date < range.from || date >= end)
                throw new StoreProviderError('INVALID_PROVIDER_RESPONSE');
              const dims = list(row.dimensions ?? []);
              const version = dims.find(
                (d) => d.dimension === 'versionCode',
              )?.int64Value;
              if (
                byVersion
                  ? !/^\d+$/.test(String(version ?? '')) || dims.length !== 1
                  : dims.length !== 0
              )
                throw new StoreProviderError('INVALID_PROVIDER_RESPONSE');
              const dimension = byVersion
                ? JSON.stringify({ version: String(version) })
                : '{}';
              const rowKey = `${date}:${dimension}`;
              if (seenRows.has(rowKey))
                throw new StoreProviderError('PROVIDER_DUPLICATE_ROW');
              seenRows.add(rowKey);
              const points = list(row.metrics).map((m) => {
                const raw = m.decimalValue?.value;
                if (
                  !['string', 'number'].includes(typeof raw) ||
                  String(raw).trim() === '' ||
                  !Number.isFinite(Number(raw)) ||
                  Number(raw) < 0 ||
                  Number(raw) > 100 ||
                  !(metrics as readonly string[]).includes(m.metric)
                )
                  throw new StoreProviderError('INVALID_PROVIDER_RESPONSE');
                return {
                  date,
                  dimension,
                  metric: `google.${m.metric}`,
                  value: Number(raw),
                };
              });
              if (new Set(points.map((p) => p.metric)).size !== points.length)
                throw new StoreProviderError('PROVIDER_DUPLICATE_ROW');
              if (!partitions.has(date))
                partitions.set(date, {
                  date,
                  dataset,
                  revision: new Date().toISOString(),
                  points: [],
                });
              partitions.get(date)!.points.push(...points);
            }
            pageToken = result.nextPageToken;
            if (!pageToken) break;
            if (typeof pageToken !== 'string' || tokens.has(pageToken))
              throw new StoreProviderError('PROVIDER_PAGINATION_LOOP');
            tokens.add(pageToken);
            if (page === 19)
              throw new StoreProviderError('PROVIDER_PAGE_LIMIT_REACHED');
          }
          // Publish only after ALL pages validate, so a partial page cannot replace a day.
          yield {
            partitions: [...partitions.values()],
            items: [
              {
                kind: 'performance',
                externalId: dataset,
                content: {
                  state: count ? 'available' : 'unavailable',
                  latestEndDate: latest,
                  timezone: 'America/Los_Angeles',
                  breakdown: byVersion ? 'version' : 'global',
                  source: 'Google Play Developer Reporting API',
                  aggregation: 'none',
                },
              },
            ],
          };
        } catch (error) {
          if (signal.aborted) throw error;
          yield sourceFailure(dataset, error);
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
      yield sourceFailure(set, error);
    }
  }
}
