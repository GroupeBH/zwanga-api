import { BadRequestException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { RedisService } from '../common/services/redis.service';

export function publicOtpPrefixes(value?: string): string[] {
  const prefixes = (value ?? '+243').split(',').map(item => item.trim().replace(/^\+/, ''));
  if (prefixes.some(prefix => !/^[1-9]\d{0,2}$/.test(prefix)))
    throw new Error('Invalid runtime configuration: OTP_PUBLIC_COUNTRY_CODES');
  return prefixes;
}

export function assertPublicDestination(config: ConfigService, digits: string) {
  const allowed = publicOtpPrefixes(config.get<string>('OTP_PUBLIC_COUNTRY_CODES'));
  if (!allowed.some(prefix => digits.startsWith(prefix)) ||
      (digits.startsWith('243') && !/^243\d{9}$/.test(digits)))
    throw new BadRequestException('Destination SMS non prise en charge.');
}

// Runs before account lookup. Do not use the paid-send counters for unknown numbers.
export const PUBLIC_REQUEST_SCRIPT = `
  local ttl = redis.call('PTTL', KEYS[1])
  if ttl > 0 then return ttl end
  if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 0 and
     redis.call('SCARD', KEYS[2]) >= tonumber(ARGV[2]) then
    return math.max(1000, redis.call('PTTL', KEYS[2]))
  end
  redis.call('SADD', KEYS[2], ARGV[1])
  if redis.call('TTL', KEYS[2]) < 0 then redis.call('EXPIRE', KEYS[2], 3600) end
  redis.call('SET', KEYS[1], '1', 'EX', ARGV[3])
  return 0`;

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export async function reservePublicOtpRequest(
  redis: RedisService, config: ConfigService, digits: string, ip: string,
) {
  assertPublicDestination(config, digits);
  const phoneHash = digest(digits);
  const limit = Number(config.get('OTP_PUBLIC_IP_DISTINCT_HOURLY_LIMIT') ?? 10);
  const cooldown = Number(config.get('OTP_SEND_COOLDOWN_SECONDS') ?? 30);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000 ||
      !Number.isInteger(cooldown) || cooldown < 1 || cooldown > 300)
    throw new ServiceUnavailableException('Limites OTP invalides.');
  let wait: unknown;
  try {
    wait = await redis.getClient().eval(PUBLIC_REQUEST_SCRIPT, {
      keys: [`otp:{requests}:phone:${phoneHash}`, `otp:{requests}:ip:${digest(ip)}`],
      arguments: [phoneHash, String(limit), String(cooldown)],
    });
  } catch {
    throw new ServiceUnavailableException('Vérification OTP momentanément indisponible.');
  }
  if (typeof wait !== 'number' || !Number.isSafeInteger(wait) || wait < 0)
    throw new ServiceUnavailableException('Vérification OTP momentanément indisponible.');
  if (wait > 0) throw new HttpException({
    code: 'OTP_SEND_LIMIT_REACHED', retryAfterSeconds: Math.ceil(wait / 1000),
    message: 'Veuillez patienter avant de demander un nouveau code.',
  }, 429);
}

export function isPrivateDeliveryError(error: unknown): boolean {
  return error instanceof HttpException && [409, 429, 503].includes(error.getStatus());
}
