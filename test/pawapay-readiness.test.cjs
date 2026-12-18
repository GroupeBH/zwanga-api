const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { checkPawaPay } = require('../scripts/check-pawapay.cjs');
const { summarize } = require('../scripts/check-pawapay-sandbox.cjs');

test('distinguishes callback targets and hides merchant data in sandbox summaries', () => {
  const rows = summarize({
    countries: [
      {
        country: 'COD',
        providers: [
          {
            provider: 'ORANGE_COD',
            currencies: [
              {
                currency: 'CDF',
                operationTypes: {
                  DEPOSIT: {
                    status: 'OPERATIONAL',
                    callbackUrl: 'https://example.invalid/api/v1/payments/pawapay/deposits/callback',
                  },
                  PAYOUT: {
                    status: 'DELAYED',
                    callbackUrl: 'https://api.zwanga.cd/secret',
                  },
                },
              },
            ],
          },
        ],
      },
    ],
  });
  assert.deepEqual(rows, [
    'ORANGE_COD CDF DEPOSIT OPERATIONAL callback chemin compatible',
    'ORANGE_COD CDF PAYOUT DELAYED callback production à remplacer',
  ]);
});

const key = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey;
const pem = key.export({ type: 'pkcs8', format: 'pem' });
const config = {
  PAWAPAY_TOKEN: 'synthetic',
  PAWAPAY_SIGNING_PRIVATE_KEY_BASE64: Buffer.from(pem).toString('base64'),
  PAWAPAY_SIGNING_KEY_ID: 'test-only',
  PAWAPAY_DEPOSITS_ENABLED: 'true',
  PAWAPAY_PAYOUTS_ENABLED: 'true',
  PAWAPAY_CALLBACK_BASE_URL: 'https://example.invalid/api/v1',
};
const missing = (env, prod = true) =>
  checkPawaPay(env, prod).filter((check) => !check.ok);

test('accepts an isolated sandbox but never certifies a browser page for a webhook', () => {
  const sandbox = {
    ...config,
    PAYMENT_ENABLED_PROVIDERS: 'pawapay',
    PAYMENT_PRIMARY_PROVIDER: 'pawapay',
    PAWAPAY_REQUIRE_SIGNED_REQUESTS: 'true',
    PAWAPAY_REQUIRE_SIGNED_CALLBACKS: 'true',
  };
  assert.deepEqual(missing(sandbox, false), []);
  assert.equal(missing(sandbox, true).length, 2);
  for (const base of [
    'https://zwanga-app.com/payments/return/success',
    'https://www.zwanga-app.com/api/v1',
    'http://127.0.0.1:5200/api/v1',
  ]) {
    assert.equal(missing({ ...sandbox, PAWAPAY_CALLBACK_BASE_URL: base }, false).length, 2);
  }
  const rows = summarize({
    countries: [{
      country: 'COD',
      providers: [{
        provider: 'ORANGE_COD',
        currencies: [{
          currency: 'CDF',
          operationTypes: {
            DEPOSIT: {
              status: 'OPERATIONAL',
              callbackUrl: 'https://zwanga-app.com/payments/return/success',
            },
          },
        }],
      }],
    }],
  });
  assert.deepEqual(rows, [
    'ORANGE_COD CDF DEPOSIT OPERATIONAL callback page web à remplacer par une API de recette',
  ]);
});

test('checks the legacy token and signature without printing secret values', () => {
  assert.deepEqual(missing(config), []);
  const output = JSON.stringify(checkPawaPay(config, true));
  for (const secret of [
    config.PAWAPAY_TOKEN,
    config.PAWAPAY_SIGNING_PRIVATE_KEY_BASE64,
    config.PAWAPAY_SIGNING_KEY_ID,
    pem,
  ])
    assert.equal(output.includes(secret), false);
});

test('refuses to certify mismatched environments, unsigned sandbox or disabled reconciliation', () => {
  assert.equal(missing(config, false).length, 2);
  assert.equal(
    missing({
      ...config,
      PAWAPAY_API_BASE_URL: 'https://api.sandbox.pawapay.io',
    }).length,
    1,
  );
  assert.equal(
    missing({ ...config, PAWAPAY_RECONCILIATION_ENABLED: 'false' }).length,
    1,
  );
  assert.equal(
    missing({ ...config, PAWAPAY_SIGNING_PRIVATE_KEY_BASE64: 'bad' }).length,
    1,
  );
  const sandbox = {
    ...config,
    PAWAPAY_REQUIRE_SIGNED_CALLBACKS: 'true',
    PAWAPAY_REQUIRE_SIGNED_REQUESTS: 'true',
  };
  assert.deepEqual(missing(sandbox, false), []);
  assert.equal(
    missing(
      {
        ...sandbox,
        PAWAPAY_CALLBACK_BASE_URL: '',
        FLEXPAY_CALLBACK_BASE_URL: 'https://api.zwanga.cd/api/v1',
      },
      false,
    ).length,
    2,
  );
});
