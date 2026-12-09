import {
  identifier,
  list,
  object,
  StoreBatch,
  StoreProviderError,
  StoreRange,
  textValue,
} from './store.types';

type Pages = (
  path: string,
  params: Record<string, string | number>,
) => AsyncIterable<any>;
const TECHNICAL_FIELDS = [
  'createdDate',
  'deviceModel',
  'osVersion',
  'architecture',
  'appPlatform',
  'devicePlatform',
  'deviceFamily',
  'appUptimeInMilliseconds',
  'batteryPercentage',
];

/** No tester identity, email, free-text comment, signed URL or raw crash log in our database. */
export async function* appleCrashFeedback(
  app: string,
  range: StoreRange,
  pages: Pages,
): AsyncGenerator<StoreBatch> {
  let imported = 0;
  for await (const page of pages(
    `/apps/${identifier(app)}/betaFeedbackCrashSubmissions`,
    {
      sort: '-createdDate',
      'filter[appPlatform]': 'IOS',
      include: 'build',
      'fields[betaFeedbackCrashSubmissions]': [
        ...TECHNICAL_FIELDS,
        'build',
      ].join(','),
      'fields[builds]': 'version',
    },
  )) {
    let older = false;
    const items = list(page.data).flatMap((row) => {
      const a = object(row.attributes),
        date = textValue(a.createdDate, 100);
      if (!Number.isFinite(Date.parse(date)))
        throw new StoreProviderError('INVALID_PROVIDER_RESPONSE');
      const reportDay = new Date(date).toISOString().slice(0, 10);
      if (reportDay < range.from) {
        older = true;
        return [];
      }
      if (reportDay > range.to) return [];
      const buildId = textValue(row.relationships?.build?.data?.id, 256);
      const build = list(page.included ?? []).find(
        (b) => b.type === 'builds' && b.id === buildId,
      );
      const numeric = (value: unknown) =>
        typeof value === 'number' && Number.isFinite(value) && value >= 0
          ? value
          : null;
      imported++;
      return [
        {
          kind: 'performance' as const,
          externalId: `beta-crash:${textValue(row.id, 256)}`,
          content: {
            category: 'beta_crash',
            state: 'available',
            source: 'Apple TestFlight crash feedback',
            modifiedAt: date,
            createdDate: date,
            buildId: buildId || null,
            version: textValue(build?.attributes?.version, 100) || null,
            deviceModel: textValue(a.deviceModel, 256),
            osVersion: textValue(a.osVersion, 100),
            architecture: textValue(a.architecture, 100),
            appPlatform: textValue(a.appPlatform, 100),
            devicePlatform: textValue(a.devicePlatform, 100),
            deviceFamily: textValue(a.deviceFamily, 100),
            appUptimeInMilliseconds: numeric(a.appUptimeInMilliseconds),
            batteryPercentage: numeric(a.batteryPercentage),
          },
        },
      ];
    });
    yield { items };
    if (older) break; // Official descending creation-date sort; do not scan older pages.
  }
  yield {
    items: [
      {
        kind: 'performance',
        externalId: 'apple.beta_crashes.capability',
        content: {
          category: 'beta_crash_summary',
          state: 'available',
          from: range.from,
          to: range.to,
          count: imported,
          definition: 'tester_submissions_not_all_crashes',
        },
      },
    ],
  };
}

export function appleTerritories(rows: any[]) {
  return rows.map((row) => ({
    territory: textValue(row.relationships?.territory?.data?.id, 32),
    available:
      typeof row.attributes?.available === 'boolean'
        ? row.attributes.available
        : null,
    preOrderEnabled:
      typeof row.attributes?.preOrderEnabled === 'boolean'
        ? row.attributes.preOrderEnabled
        : null,
    releaseDate: textValue(row.attributes?.releaseDate, 100) || null,
  }));
}
