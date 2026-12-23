import { generateKeyPairSync } from 'node:crypto';
import { validatePaymentConfiguration as validate } from './payment.config';

describe('payment startup checks', () => {
  const flex = { NODE_ENV: 'production', FLEXPAY_TOKEN: 'example' };
  const sandbox = {
    NODE_ENV: 'production', APP_ENV: 'staging', PAWAPAY_DEPOSITS_ENABLED: 'true',
    PAWAPAY_API_TOKEN: 'example', PAWAPAY_API_BASE_URL: 'https://api.sandbox.pawapay.io',
    PAWAPAY_CALLBACK_BASE_URL: 'https://staging.example.org/api/v1',
    PAWAPAY_SIGNING_KEY_ID: 'sandbox',
    PAWAPAY_SIGNING_PRIVATE_KEY_BASE64: Buffer.from(generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
  };
  it.each(['', 'http://api.example.org', 'https://localhost', 'https://127.0.0.1', 'https://api.internal'])(
    'rejects non-public FlexPay callback base %s', base => {
      expect(() => validate({ ...flex, FLEXPAY_CALLBACK_BASE_URL: base })).toThrow('FLEXPAY_CALLBACK_BASE_URL');
    });
  it('checks overrides even with a valid base', () => {
    const env = { ...flex, PUBLIC_API_BASE_URL: 'https://api.example.org/api/v1' };
    expect(() => validate(env)).not.toThrow();
    expect(() => validate({ ...env, FLEXPAY_WALLET_CALLBACK_URL: 'http://localhost' })).toThrow('FLEXPAY_WALLET_CALLBACK_URL');
  });
  it('keeps live and sandbox hosts separate and validates active keys only', () => {
    expect(() => validate(sandbox)).not.toThrow();
    expect(() => validate({ ...sandbox, APP_ENV: 'production' })).toThrow('PAWAPAY_API_BASE_URL');
    expect(() => validate({ ...sandbox, PAWAPAY_API_BASE_URL: 'https://api.pawapay.io' })).toThrow('PAWAPAY_API_BASE_URL');
    expect(() => validate({ ...sandbox, PAWAPAY_SIGNING_PRIVATE_KEY_BASE64: 'invalid' })).toThrow('PAWAPAY_SIGNING_PRIVATE_KEY_BASE64');
    expect(() => validate({ NODE_ENV: 'production', PAWAPAY_DEPOSITS_ENABLED: 'false' })).not.toThrow();
  });
});
