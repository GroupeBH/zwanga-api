// Offline only. Never print a value or propagate a parser/crypto error to stdout.
const { readFileSync, existsSync } = require('node:fs');
const { parseEnv } = require('node:util');
require('ts-node/register/transpile-only');
const { readPawaPaySigningKey } = require('../src/payments/pawapay-signature');

function checkPawaPay(env, production = env.NODE_ENV === 'production') {
  const checks = [];
  const get = (name) => env[name]?.trim() || '';
  const check = (setting, valid) =>
    checks.push({ setting, ok: Boolean(valid) });
  const enabled = (get('PAYMENT_ENABLED_PROVIDERS') || 'flexpay,pawapay')
    .toLowerCase()
    .split(',')
    .map((name) => name.trim());
  const isolated = !production && enabled.length === 1 && enabled[0] === 'pawapay';
  const primary = isolated ? 'pawapay' : 'flexpay';
  check(
    isolated
      ? 'PAYMENT_ENABLED_PROVIDERS (pawapay seul, sandbox isolée)'
      : 'PAYMENT_ENABLED_PROVIDERS (flexpay,pawapay)',
    isolated || (enabled.includes('flexpay') && enabled.includes('pawapay')),
  );
  check(
    'PAYMENT_PRIMARY_PROVIDER (' + primary + ')',
    (get('PAYMENT_PRIMARY_PROVIDER') || 'flexpay').toLowerCase() === primary,
  );
  check(
    'PAWAPAY_API_TOKEN ou PAWAPAY_TOKEN',
    get('PAWAPAY_API_TOKEN') || get('PAWAPAY_TOKEN'),
  );
  const host = production
    ? 'https://api.pawapay.io'
    : 'https://api.sandbox.pawapay.io';
  check(
    'PAWAPAY_API_BASE_URL (défaut compatible si absent)',
    !get('PAWAPAY_API_BASE_URL') ||
      get('PAWAPAY_API_BASE_URL').replace(/\/$/, '') === host,
  );
  check(
    'PAWAPAY_SIGNING_KEY_ID',
    /^[\w:.-]+$/.test(env.PAWAPAY_SIGNING_KEY_ID || ''),
  );
  let validKey = false;
  try {
    const pem = Buffer.from(
      get('PAWAPAY_SIGNING_PRIVATE_KEY_BASE64'),
      'base64',
    ).toString('utf8');
    readPawaPaySigningKey(pem, 'OFFLINE_CHECK');
    validKey = true;
  } catch {
    /* Report only the variable name. */
  }
  check('PAWAPAY_SIGNING_PRIVATE_KEY_BASE64', validKey);
  for (const flag of [
    'PAWAPAY_REQUIRE_SIGNED_REQUESTS',
    'PAWAPAY_REQUIRE_SIGNED_CALLBACKS',
  ]) {
    check(
      flag + (production ? ' (imposé en production)' : ' (recette signée)'),
      production || env[flag] === 'true',
    );
  }
  const base =
    get('PAWAPAY_CALLBACK_BASE_URL') ||
    get('FLEXPAY_CALLBACK_BASE_URL') ||
    get('PUBLIC_API_BASE_URL');
  const prefix = (get('API_PREFIX') || 'api/v1').replace(/^\/+|\/+$/g, '');
  for (const name of ['DEPOSIT', 'PAYOUT']) {
    const path = '/payments/pawapay/' + name.toLowerCase() + 's/callback';
    const override = 'PAWAPAY_' + name + '_CALLBACK_URL';
    let valid = false;
    try {
      const url = new URL(get(override) || base.replace(/\/+$/, '') + path);
      valid =
        url.protocol === 'https:' &&
        !url.search &&
        !url.hash &&
        !url.username &&
        !url.password &&
        !['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(
          url.hostname,
        ) &&
        !['zwanga-app.com', 'www.zwanga-app.com'].includes(url.hostname) &&
        (production || url.hostname !== 'api.zwanga.cd') &&
        url.pathname === '/' + prefix + path;
    } catch {
      /* No raw URLs in logs. */
    }
    check(
      override +
        (production
          ? ' ou base HTTPS'
          : ' ou base HTTPS de test hors production'),
      valid,
    );
  }
  check(
    'PAWAPAY_RECONCILIATION_ENABLED (actif par défaut)',
    env.PAWAPAY_RECONCILIATION_ENABLED !== 'false',
  );
  for (const name of ['PAWAPAY_DEPOSITS_ENABLED', 'PAWAPAY_PAYOUTS_ENABLED']) {
    check(name, env[name] === 'true');
  }
  return checks;
}

if (require.main === module) {
  try {
    const env = {
      ...(existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {}),
      ...process.env,
    };
    const production =
      process.argv.includes('--production') || env.NODE_ENV === 'production';
    console.log(
      'Contrôle local hors ligne pour ' +
        (production ? 'la production' : 'la sandbox signée'),
    );
    const checks = checkPawaPay(env, production);
    for (const check of checks)
      console.log(check.ok ? 'OK' : 'À CONFIGURER', check.setting);
    console.log(
      'Validité du jeton, droits, solde et accessibilité des callbacks non vérifiés.',
    );
    if (checks.some((check) => !check.ok)) process.exitCode = 1;
  } catch {
    console.error('Lecture de configuration impossible. Détails masqués.');
    process.exitCode = 2;
  }
}
module.exports = { checkPawaPay };
