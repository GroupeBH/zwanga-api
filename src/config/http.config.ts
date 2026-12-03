import {
  type EnvironmentValues,
  invalidConfiguration,
  positiveInteger,
} from './config-value';

export interface HttpRuntimeConfiguration {
  readonly port: number;
  readonly throttle: { readonly ttl: number; readonly limit: number };
}

export function httpConfiguration(
  env: EnvironmentValues,
): HttpRuntimeConfiguration {
  // Keep THROTTLE_TTL (seconds) compatible; THROTTLE_TTL_MS has precedence.
  const ttl = Number(
    env.THROTTLE_TTL_MS ?? Number(env.THROTTLE_TTL ?? 60) * 1000,
  );
  if (!Number.isFinite(ttl) || ttl < 1000)
    invalidConfiguration('THROTTLE_TTL_MS/THROTTLE_TTL');
  const limit =
    env.THROTTLE_LIMIT === ''
      ? invalidConfiguration('THROTTLE_LIMIT')
      : positiveInteger(env, 'THROTTLE_LIMIT', 10);
  return {
    port: positiveInteger(env, 'PORT', 5200, 65535),
    throttle: { ttl, limit },
  };
}
