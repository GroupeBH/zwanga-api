import { isIP } from 'node:net';
import { readPawaPaySigningKey } from '../payments/pawapay-signature';
import { EnvironmentValues, invalidConfiguration, requireValue } from './config-value';

function setting(env: EnvironmentValues, key: string): string {
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

function requirePublicUrl(env: EnvironmentValues, ...keys: string[]) {
  const key = keys.find(k => setting(env, k)) ?? keys[0];
  try {
    const url = new URL(setting(env, key));
    const host = url.hostname.replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
        !host.includes('.') || isIP(host) || /\.(localhost|local|internal|lan)$/.test(host))
      invalidConfiguration(key);
  } catch {
    invalidConfiguration(key);
  }
}

export function validatePaymentConfiguration(env: EnvironmentValues) {
  const production = env.NODE_ENV === 'production';
  const providers = (setting(env, 'PAYMENT_ENABLED_PROVIDERS') || 'flexpay,pawapay')
    .toLowerCase().split(',').map(item => item.trim());
  const flexConfigured = ['FLEXPAY_TOKEN', 'FLEX_PAIE_TOKEN', 'FLEXPAY_MERCHANT_CODE', 'FLEXPAY_MERCHANT']
    .some(key => setting(env, key));
  if (production && providers.includes('flexpay') && flexConfigured) {
    // Wallet withdrawals always build their URL from a base, even with a generic override.
    requirePublicUrl(env, 'FLEXPAY_CALLBACK_BASE_URL', 'PUBLIC_API_BASE_URL');
    for (const key of Object.keys(env)) {
      if (/^FLEXPAY_(?:[A-Z_]+_)?CALLBACK_URL$/.test(key) && setting(env, key))
        requirePublicUrl(env, key);
    }
  }

  const operations = ['DEPOSIT', 'PAYOUT', 'REFUND'].filter(operation =>
    env[`PAWAPAY_${operation}S_ENABLED`] === 'true' &&
      (operation === 'REFUND' || providers.includes('pawapay')));
  if (!operations.length) return;
  if (!setting(env, 'PAWAPAY_TOKEN')) requireValue(env, 'PAWAPAY_API_TOKEN');
  if (env.PAWAPAY_RECONCILIATION_ENABLED === 'false')
    invalidConfiguration('PAWAPAY_RECONCILIATION_ENABLED');

  const expectedHost = production && env.APP_ENV !== 'staging' ? 'api.pawapay.io' : 'api.sandbox.pawapay.io';
  const base = setting(env, 'PAWAPAY_API_BASE_URL');
  if (base && base.replace(/\/$/, '') !== `https://${expectedHost}`)
    invalidConfiguration('PAWAPAY_API_BASE_URL');
  if (production) {
    for (const operation of operations)
      requirePublicUrl(env, `PAWAPAY_${operation}_CALLBACK_URL`, 'PAWAPAY_CALLBACK_BASE_URL',
        'FLEXPAY_CALLBACK_BASE_URL', 'PUBLIC_API_BASE_URL');
  }
  const id = setting(env, 'PAWAPAY_SIGNING_KEY_ID');
  const encoded = setting(env, 'PAWAPAY_SIGNING_PRIVATE_KEY_BASE64');
  if (production || env.PAWAPAY_REQUIRE_SIGNED_REQUESTS === 'true' || id || encoded) {
    requireValue(env, 'PAWAPAY_SIGNING_KEY_ID');
    requireValue(env, 'PAWAPAY_SIGNING_PRIVATE_KEY_BASE64');
    if (id !== env.PAWAPAY_SIGNING_KEY_ID) invalidConfiguration('PAWAPAY_SIGNING_KEY_ID');
    try {
      readPawaPaySigningKey(Buffer.from(encoded, 'base64').toString('utf8'), id);
    } catch {
      invalidConfiguration('PAWAPAY_SIGNING_PRIVATE_KEY_BASE64 / PAWAPAY_SIGNING_KEY_ID');
    }
  }
}
