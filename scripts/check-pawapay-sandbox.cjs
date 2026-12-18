// One read-only request to the official sandbox. No merchant identifiers,
// callback URLs, balances, provider responses or credentials in the output.
const { readFileSync } = require('node:fs');
const { parseEnv } = require('node:util');
require('ts-node/register/transpile-only');
const {
  pawaPayOperationEntries,
} = require('../src/payments/pawapay-configuration');

const sandbox = 'https://api.sandbox.pawapay.io';
function summarize(payload) {
  if (!Array.isArray(payload?.countries)) throw new Error();
  const country = payload.countries.find((entry) => entry.country === 'COD');
  const operations = [];
  for (const provider of country?.providers || []) {
    if (!/^[A-Z0-9_]{1,48}_COD$/.test(provider.provider)) continue;
    for (const currency of provider.currencies || []) {
      if (!['CDF', 'USD'].includes(currency.currency)) continue;
      for (const { type: kind, detail: info } of pawaPayOperationEntries(
        currency.operationTypes,
      )) {
        const available = ['OPERATIONAL', 'DELAYED'].includes(info.status);
        let callback = 'à vérifier';
        if (info.callbackUrl) {
          try {
            const url = new URL(info.callbackUrl);
            if (url.hostname === 'api.zwanga.cd') {
              callback = 'production à remplacer';
            } else if (
              ['zwanga-app.com', 'www.zwanga-app.com'].includes(url.hostname) ||
              url.pathname.startsWith('/payments/return/')
            ) {
              callback = 'page web à remplacer par une API de recette';
            } else if (
              url.protocol === 'https:' &&
              url.pathname.endsWith(
                '/payments/pawapay/' + kind.toLowerCase() + 's/callback',
              )
            ) {
              callback = 'chemin compatible';
            }
          } catch {
            /* Keep the invalid URL private. */
          }
        }
        operations.push(
          [
            provider.provider,
            currency.currency,
            kind,
            available ? info.status : 'indisponible',
            'callback ' + callback,
          ].join(' '),
        );
      }
    }
  }
  return operations;
}

async function main() {
  const env = parseEnv(readFileSync('.env', 'utf8'));
  const token = env.PAWAPAY_API_TOKEN?.trim() || env.PAWAPAY_TOKEN?.trim();
  const base = env.PAWAPAY_API_BASE_URL?.trim().replace(/\/$/, '');
  if (
    !token ||
    env.NODE_ENV?.trim().toLowerCase() === 'production' ||
    process.env.NODE_ENV === 'production' ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
    (base && base !== sandbox)
  ) {
    console.error(
      'Vérification refusée. Vérifier le jeton sandbox local, TLS et l’environnement.',
    );
    process.exitCode = 2;
    return;
  }
  const response = await fetch(sandbox + '/v2/active-conf', {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  });
  console.log('Sandbox pawaPay, GET active-conf, HTTP', response.status);
  if (!response.ok) {
    process.exitCode = 1;
    return;
  }
  const payload = await response.json();
  const summary = summarize(payload);
  if (!summary.length) {
    console.log('Aucune opération RDC CDF ou USD trouvée.');
    process.exitCode = 1;
  }
  for (const line of summary) console.log(line);
}

if (require.main === module)
  main().catch(() => {
    console.error(
      'Échec de lecture ou réponse sandbox inattendue. Détails masqués.',
    );
    process.exitCode = 2;
  });
module.exports = { summarize };
