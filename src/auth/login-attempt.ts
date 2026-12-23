import { HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { RedisService } from '../common/services/redis.service';
import { loginPhone } from './login-phone';
import { ACQUIRE_LOGIN_ATTEMPT, FINISH_LOGIN_ATTEMPT } from './login-attempt.scripts';

export function loginAttemptKeys(phone: string): string[] {
  const hash = createHash('sha256').update(loginPhone(phone)).digest('hex');
  return ['failures', 'cooldown', 'lease'].map(name => `auth:login:v1:{${hash}}:${name}`);
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({ code: 'LOGIN_PROTECTION_UNAVAILABLE',
    message: 'Connexion momentanément indisponible. Réessayez dans un instant.' });
}

function limited(waitMs: number): HttpException {
  const seconds = Math.ceil(waitMs / 1000);
  return new HttpException({ code: 'LOGIN_TEMPORARILY_LIMITED',
    message: `Veuillez patienter ${seconds} secondes avant de réessayer.`,
    retryAfterSeconds: seconds }, HttpStatus.TOO_MANY_REQUESTS);
}

/** Protect credential verification only; issue/persist JWTs AFTER this resolves.
 * Never sleep, hold an SQL transaction, or retry an ambiguous Redis command.
 * A lost/expired lease fails closed before any session can be issued.
 */
export async function protectPasswordLogin<T>(
  redis: RedisService, rawPhone: string, verify: (canonicalPhone: string) => Promise<T>,
): Promise<T> {
  const phone = loginPhone(rawPhone);
  return protectCredentialVerification(redis, loginAttemptKeys(phone), () => verify(phone));
}

/** The identity comes from the authenticated row, never from the request body.
 * Share login counters for phone accounts; retain protection for legacy admins
 * without a phone using their immutable database ID instead.
 */
export function protectAdminPasswordChange<T>(
  redis: RedisService, account: { id: string; phone?: string | null }, verify: () => Promise<T>,
): Promise<T> {
  if (account.phone) return protectPasswordLogin(redis, account.phone, verify);
  if (!account.id) throw unavailable();
  const hash = createHash('sha256').update(account.id).digest('hex');
  const keys = ['failures', 'cooldown', 'lease'].map(name => `auth:admin-password:v1:{${hash}}:${name}`);
  return protectCredentialVerification(redis, keys, verify);
}

async function protectCredentialVerification<T>(
  redis: RedisService, keys: string[], verify: () => Promise<T>,
): Promise<T> {
  const owner = randomUUID();
  const evaluate = async (script: string, args: string[]): Promise<number> => {
    try {
      // RedisService applies bounded command deadlines and disables retries.
      const result = await redis.getClient().eval(script, { keys, arguments: args });
      if (typeof result !== 'number' || !Number.isSafeInteger(result) || result < 0 || result > 900000) {
        throw new Error('INVALID_LOGIN_ATTEMPT_RESULT');
      }
      return result;
    } catch {
      // No phone, PIN, Redis address, or provider error in the public response.
      throw unavailable();
    }
  };
  const waitMs = await evaluate(ACQUIRE_LOGIN_ATTEMPT, [owner]);
  if (waitMs > 0) throw limited(waitMs);

  let verified: T;
  try {
    verified = await verify();
  } catch (error) {
    // Operational/validation failures are not failed credential guesses.
    const failed = error instanceof HttpException && error.getStatus() === HttpStatus.UNAUTHORIZED;
    const delay = await evaluate(FINISH_LOGIN_ATTEMPT, [owner, failed ? 'failure' : 'abort']);
    if (!failed && delay !== 0) throw unavailable();
    if (delay > 0) throw limited(delay);
    throw error;
  }
  if (await evaluate(FINISH_LOGIN_ATTEMPT, [owner, 'success']) !== 0) throw unavailable();
  return verified;
}
