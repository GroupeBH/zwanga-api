import type { ConfigService } from '@nestjs/config';

export type LocalSmsTest = { phoneHash: string; since: Date };
type GuestSettings = { origin: string; test?: LocalSmsTest };

/** A separate opt-in keeps older servers disabled and prevents a test from enabling normal delivery. */
function localSmsTest(config: ConfigService): LocalSmsTest | undefined {
  const phoneHash = config.get<string>('GUEST_RIDES_TEST_PHONE_SHA256') ?? '';
  const since = new Date(config.get<string>('GUEST_RIDES_TEST_SINCE') ?? '');
  const age = Date.now() - since.getTime();
  if (config.get('NODE_ENV') !== 'development' || config.get('DATABASE_URL') ||
      !['localhost', '127.0.0.1', '::1'].includes(config.get<string>('DATABASE_HOST') ?? '') ||
      !/^[0-9a-f]{64}$/.test(phoneHash) || !Number.isFinite(age) || age < 0 || age >= 86400000) return;
  return { phoneHash, since };
}

export function guestRideSettings(config?: ConfigService): GuestSettings | undefined {
  if (!config) return;
  const mode = config.get('GUEST_RIDES_ENABLED');
  const test = mode === 'local-sms' ? localSmsTest(config) : undefined;
  if (mode !== 'true' && !test) return;
  try {
    const url = new URL(test ? config.get<string>('GUEST_RIDES_TEST_WEB_URL') || '' :
      config.get<string>('ZWANGA_PUBLIC_WEB_URL') || 'https://zwanga-app.com');
    // Only the local test may use HTTP over loopback (desktop or adb reverse).
    const loopback = test && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol === 'https:' || loopback) && !url.username && !url.password &&
        url.pathname === '/' && !url.search && !url.hash) return { origin: url.origin, test };
  } catch {
    // Invalid configuration must never be logged with embedded credentials.
    return;
  }
}
