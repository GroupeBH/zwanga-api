import {
  type EnvironmentValues,
  optionalUrl,
  positiveInteger,
  requireValue,
} from './config-value';

export interface DatabaseRuntimeConfiguration {
  readonly poolMax: number;
  readonly synchronize: boolean;
}

export function databaseConfiguration(
  env: EnvironmentValues,
  worker: boolean,
): DatabaseRuntimeConfiguration {
  optionalUrl(env, 'DATABASE_URL', ['postgres:', 'postgresql:']);
  positiveInteger(env, 'DATABASE_PORT', 5432, 65535);
  for (const [key, fallback] of [
    ['DATABASE_CONNECTION_TIMEOUT_MS', 5000],
    ['DATABASE_STATEMENT_TIMEOUT_MS', 30000],
    ['DATABASE_LOCK_TIMEOUT_MS', 5000],
  ] as const)
    positiveInteger(env, key, fallback);
  if (env.NODE_ENV === 'production' && !env.DATABASE_URL) {
    for (const key of [
      'DATABASE_HOST',
      'DATABASE_USER',
      'DATABASE_PASSWORD',
      'DATABASE_NAME',
    ])
      requireValue(env, key);
  }
  return {
    // Preserve the existing worker cap; never inherit the API's pool size.
    poolMax: worker ? 3 : positiveInteger(env, 'DATABASE_POOL_MAX', 10),
    synchronize:
      !worker &&
      env.NODE_ENV !== 'production' &&
      env.TYPEORM_SYNCHRONIZE === 'true',
  };
}
