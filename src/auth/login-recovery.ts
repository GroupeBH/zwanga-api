import { ServiceUnavailableException } from '@nestjs/common';
import { RedisService } from '../common/services/redis.service';
import { loginAttemptKeys } from './login-attempt';
import { loginAccountLimitKey } from './login-account-limits';

// Also fence verifiers that started before the proven recovery. Their FINISH
// must fail, and the SQL credential CAS protects any already-finished verifier.
export const RESET_LOGIN_PROTECTION = `redis.call('DEL', unpack(KEYS)); return 0`;

/** Only after a valid, unused recovery proof and locked account eligibility.
 * No IP quota, other account, OTP proof or session key is touched.
 */
export async function resetRecoveredLoginProtection(redis: RedisService, phone: string): Promise<void> {
  const groups = [
    loginAttemptKeys(phone),
    [`throttle:v2:${loginAccountLimitKey(phone)}`],
    // Remove the previous daily key too during a rolling deployment.
    [`throttle:v2:${loginAccountLimitKey(phone, 86_400_000)}`],
  ];
  try {
    // Each command stays in a single Redis Cluster slot. No scan or flush.
    const results = await Promise.all(groups.map(keys => redis.getClient().eval(
      RESET_LOGIN_PROTECTION, { keys, arguments: [] },
    )));
    if (results.some(result => result !== 0)) throw new Error('INVALID_RESET_RESULT');
  } catch {
    throw new ServiceUnavailableException(
      'Réinitialisation temporairement indisponible. Réessayez dans un instant.',
    );
  }
}
