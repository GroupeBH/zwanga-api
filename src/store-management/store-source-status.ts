import { StoreBatch, StoreProviderError } from './store.types';

export type StoreExecutor = 'api_cron' | 'bullmq';
export type StoreSourceIssue = { source: string; code: string };
export type StoreExecution = {
  executor: StoreExecutor;
  issues: StoreSourceIssue[];
};

// Only internal dataset keys and diagnostic codes may reach history or logs.
// Never accept arbitrary report IDs, URLs, provider messages or job inputs.
const DATASET = /^(?:[a-zA-Z]+MetricSet(?:_by_version)?|google\.error_issues\.capability|apple_(?:downloads|engagement|installs|sessions)|apple\.(?:power_performance|(?:beta_crashes|sales|crash_analytics)\.capability))$/;
export function storeSourceIssue(source: unknown, code: unknown): StoreSourceIssue {
  return {
    source: typeof source === 'string' && source.length <= 80 && DATASET.test(source)
      ? source : 'unknown',
    code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(code)
      ? code : 'SYNC_PROCESSING_FAILED',
  };
}

export function readExecution(details: Record<string, unknown>): StoreExecution | null {
  const { executor, issues } = details;
  if (executor !== 'api_cron' && executor !== 'bullmq') return null;
  return {
    executor,
    issues: Array.isArray(issues)
      ? issues.slice(0, 24).map((issue) => storeSourceIssue(issue?.source, issue?.code))
      : [],
  };
}

export function sourceAvailable(externalId: string): StoreBatch {
  return {
    items: [
      {
        kind: 'performance',
        externalId,
        content: { category: 'capability', state: 'available' },
      },
    ],
  };
}

/** A safe per-source diagnostic, never a provider response/URL/token. */
export function sourceFailure(
  externalId: string,
  failure: unknown,
): StoreBatch {
  if (!(failure instanceof StoreProviderError)) throw failure;
  return {
    sourceError: {
      code: failure.code,
      retryable: failure.retryable,
      retryAfterSeconds: failure.retryAfterSeconds,
    },
    items: [
      {
        kind: 'performance',
        externalId,
        content: { state: 'unavailable', errorCode: failure.code },
      },
    ],
  };
}
