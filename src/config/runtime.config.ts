import {
  type EnvironmentValues,
  invalidConfiguration,
  optionalUrl,
  positiveInteger,
  requireValue,
} from './config-value';
import {
  databaseConfiguration,
  type DatabaseRuntimeConfiguration,
} from './database.config';
import {
  httpConfiguration,
  type HttpRuntimeConfiguration,
} from './http.config';

import { validatePaymentConfiguration } from './payment.config';
import { publicOtpPrefixes } from '../otp/public-otp.policy';

export type RuntimeRole = 'api' | 'worker';
export interface ApiRuntimeConfiguration {
  readonly role: 'api';
  readonly http: HttpRuntimeConfiguration;
  readonly database: DatabaseRuntimeConfiguration;
}
export interface WorkerRuntimeConfiguration {
  readonly role: 'worker';
  readonly database: DatabaseRuntimeConfiguration;
}

/** Keep legacy flat keys intact; typed, non-secret namespaces are adopted gradually. */
export function validateRuntimeEnvironment(
  env: EnvironmentValues,
  role: RuntimeRole,
) {
  if (
    env.DIDIT_ADMIN_REVIEW_ENABLED !== undefined &&
    env.DIDIT_ADMIN_REVIEW_ENABLED !== 'true' &&
    env.DIDIT_ADMIN_REVIEW_ENABLED !== 'false'
  )
    invalidConfiguration('DIDIT_ADMIN_REVIEW_ENABLED');
  if (
    env.BULLMQ_ENABLED !== undefined &&
    env.BULLMQ_ENABLED !== 'true' &&
    env.BULLMQ_ENABLED !== 'false'
  )
    invalidConfiguration('BULLMQ_ENABLED');
  if (role === 'worker' && env.BULLMQ_ENABLED !== 'true')
    invalidConfiguration('BULLMQ_ENABLED');
  if (
    env.STORE_IMPORTS_BULLMQ_ENABLED !== undefined &&
    env.STORE_IMPORTS_BULLMQ_ENABLED !== 'true' &&
    env.STORE_IMPORTS_BULLMQ_ENABLED !== 'false'
  )
    invalidConfiguration('STORE_IMPORTS_BULLMQ_ENABLED');
  const database = databaseConfiguration(env, role === 'worker');
  let runtime: ApiRuntimeConfiguration | WorkerRuntimeConfiguration;
  if (role === 'api') {
    validatePaymentConfiguration(env);
    publicOtpPrefixes(env.OTP_PUBLIC_COUNTRY_CODES as string | undefined);
    positiveInteger(env, 'OTP_PUBLIC_IP_DISTINCT_HOURLY_LIMIT', 10, 1000);
    optionalUrl(env, 'REDIS_URL', ['redis:', 'rediss:']);
    positiveInteger(env, 'REDIS_PORT', 6379, 65535);
    if (env.NODE_ENV === 'production') {
      requireValue(env, 'JWT_SECRET');
      requireValue(env, 'JWT_REFRESH_SECRET');
      if (!env.REDIS_URL) requireValue(env, 'REDIS_HOST');
    }
    runtime = { role, database, http: httpConfiguration(env) };
  } else runtime = { role, database };
  // Queue URL/TLS/isolation, provider settings and business policies retain their
  // dedicated validators. No JWT/payment secrets are required by workers.
  return { ...env, runtime };
}
