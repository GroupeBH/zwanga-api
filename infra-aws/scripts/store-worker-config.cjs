'use strict';
// Explicit list, never copy the API's JWT/payment/OTP environment to workers.
const STORE_WORKER_SETTINGS = [
  'APP_UPDATES_FROM_STORES_ENABLED', 'STORE_MANAGEMENT_ENABLED', 'STORE_SYNC_ENABLED', 'STORE_REVIEW_REPLIES_ENABLED',
  'STORE_GOOGLE_AUTH_MODE', 'STORE_GOOGLE_PACKAGE_NAME', 'STORE_GOOGLE_CLIENT_EMAIL', 'STORE_GOOGLE_PRIVATE_KEY',
  'STORE_GOOGLE_WIF_AUDIENCE', 'STORE_GOOGLE_REPORTS_BUCKET', 'STORE_GOOGLE_TEMPORARY_EDITS_ENABLED',
  'STORE_APPLE_APP_ID', 'STORE_APPLE_ISSUER_ID', 'STORE_APPLE_KEY_ID', 'STORE_APPLE_PRIVATE_KEY',
  'STORE_APPLE_SALES_REPORTS_ENABLED', 'STORE_APPLE_VENDOR_NUMBER', 'STORE_APPLE_REPORT_HOSTS', 'STORE_GOOGLE_INSTALL_DIMENSIONS',
];
function copyStoreWorkerSettings(api, worker) {
  for (const name of STORE_WORKER_SETTINGS) {
    const secrets = (api?.secrets || []).filter(s => s.name === name);
    const values = (api?.environment || []).filter(s => s.name === name);
    if (secrets.length + values.length > 1) throw new Error('Ambiguous store worker configuration');
    if (values.length && name.endsWith('_PRIVATE_KEY')) throw new Error('Store credentials must use SSM references');
    if (values.length && name.endsWith('_ENABLED') && !['true', 'false'].includes(values[0].value)) throw new Error('Invalid store worker flag');
    worker.secrets = (worker.secrets || []).filter(s => s.name !== name);
    worker.environment = (worker.environment || []).filter(s => s.name !== name);
    worker.secrets.push(...secrets.map(s => ({ ...s })));
    worker.environment.push(...values.map(s => ({ ...s })));
  }
}
module.exports = { copyStoreWorkerSettings, STORE_WORKER_SETTINGS };
