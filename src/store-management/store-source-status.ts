import { StoreBatch, StoreProviderError } from './store.types';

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
