import { StoreProviderError } from './store.types';

export const GOOGLE_SLOW_START_RATE = 'google.slowStartRate';
const START_TYPES = ['COLD', 'WARM', 'HOT'] as const;

export function googleVitalDimensions(
  set: string,
  byVersion: boolean,
): string[] {
  return [
    ...(byVersion ? ['versionCode'] : []),
    ...(set === 'slowStartRateMetricSet' ? ['startType'] : []),
  ];
}

function invalid(): never {
  // No raw provider value in exceptions, audit records or logs.
  throw new StoreProviderError('INVALID_PROVIDER_RESPONSE');
}

function versionCode(dimension: Record<string, unknown>): string {
  // The Reporting API exposes a oneof stringValue / int64Value. Its metric-set
  // guide also describes versionCode as a numeric string. Accept either wire
  // representation, but never labels, ambiguous unions or lossy JS numbers.
  const hasInt = Object.hasOwn(dimension, 'int64Value');
  const hasString = Object.hasOwn(dimension, 'stringValue');
  if (hasInt === hasString) invalid();
  const raw = hasInt ? dimension.int64Value : dimension.stringValue;
  if (
    typeof raw !== 'string' ||
    !/^(0|[1-9]\d{0,18})$/.test(raw) ||
    BigInt(raw) > 9223372036854775807n
  )
    invalid();
  return raw;
}

/** Exact requested dimensions, stable serialization and no cross-type aggregation. */
export function googleVitalDimension(
  raw: unknown,
  expected: readonly string[],
): string {
  const rows = raw === undefined ? [] : raw;
  if (!Array.isArray(rows) || rows.length !== expected.length) invalid();
  const dimensions = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid();
    const name = row.dimension;
    if (
      typeof name !== 'string' ||
      !expected.includes(name) ||
      dimensions.has(name)
    )
      invalid();
    dimensions.set(name, row);
  }
  const result: Record<string, string> = {};
  // Stable order irrespective of the order of dimensions returned by Google.
  if (expected.includes('versionCode')) {
    const version = dimensions.get('versionCode');
    if (!version) invalid();
    result.version = versionCode(version);
  }
  if (expected.includes('startType')) {
    const start = dimensions.get('startType');
    if (
      !start ||
      Object.hasOwn(start, 'int64Value') ||
      typeof start.stringValue !== 'string' ||
      !(START_TYPES as readonly string[]).includes(start.stringValue)
    )
      invalid();
    result.startType = start.stringValue;
  }
  return JSON.stringify(result);
}
