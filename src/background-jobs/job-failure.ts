// Only fixed values may leave the worker. Provider errors often contain raw payloads.
const failureCodes = {
  '23505': 'unique-conflict',
  '23503': 'reference-conflict',
  '40001': 'serialization',
  '40P01': 'deadlock',
  '55P03': 'lock-timeout',
  '57014': 'query-cancelled',
  '53300': 'connection-capacity',
  ECONNRESET: 'connection-reset',
  ECONNREFUSED: 'connection-refused',
  ETIMEDOUT: 'timeout',
  ENOTFOUND: 'dns',
  EAI_AGAIN: 'dns',
  TypeError: 'type-error',
  RangeError: 'range-error',
  SyntaxError: 'syntax-error',
  AbortError: 'aborted',
  TimeoutError: 'timeout',
  Error: 'unknown',
} as const;
export type FailureCategory = (typeof failureCodes)[keyof typeof failureCodes];

export function isFailureCategory(value: unknown): value is FailureCategory {
  return Object.values(failureCodes).some((label) => label === value);
}

export class JobFailure extends Error {
  readonly category: FailureCategory;
  constructor(error: unknown) {
    super('BACKGROUND_JOB_FAILED');
    const code = error instanceof Error && 'code' in error ? error.code : null;
    const key =
      typeof code === 'string' && Object.hasOwn(failureCodes, code)
        ? code
        : error instanceof Error
          ? error.name
          : 'Error';
    this.category = Object.hasOwn(failureCodes, key)
      ? failureCodes[key as keyof typeof failureCodes]
      : 'unknown';
  }
}
