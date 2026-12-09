'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { copyStoreWorkerSettings, STORE_WORKER_SETTINGS } = require('../infra-aws/scripts/store-worker-config.cjs');

test('Store worker mirrors explicit API settings, not unrelated credentials or stale flags', () => {
  const api = { secrets: [{ name: 'STORE_APPLE_PRIVATE_KEY', valueFrom: 'test-ssm-reference' }, { name: 'JWT_SECRET', valueFrom: 'must-not-copy' }], environment: [{ name: 'STORE_MANAGEMENT_ENABLED', value: 'false' }] };
  const worker = { secrets: [], environment: [{ name: 'STORE_MANAGEMENT_ENABLED', value: 'true' }, { name: 'STORE_SYNC_ENABLED', value: 'true' }, { name: 'NODE_ENV', value: 'production' }] };
  copyStoreWorkerSettings(api, worker);
  assert.deepEqual(worker.secrets, [api.secrets[0]]);
  assert.deepEqual(worker.environment, [{ name: 'NODE_ENV', value: 'production' }, api.environment[0]]);
  assert.equal(api.secrets.length, 2);
});
test('rejects ambiguous settings and plaintext credentials without echoing values', () => {
  for (const api of [
    { environment: [{ name: 'STORE_APPLE_PRIVATE_KEY', value: 'must-not-print' }] },
    { environment: [{ name: 'STORE_SYNC_ENABLED', value: 'on' }] },
    { secrets: [{ name: 'STORE_SYNC_ENABLED', valueFrom: 'a' }], environment: [{ name: 'STORE_SYNC_ENABLED', value: 'true' }] },
  ]) assert.throws(() => copyStoreWorkerSettings(api, {}), error => !error.message.includes('must-not-print'));
});
test('Terraform includes every allowed Store setting and monitors the new queue', () => {
  const infra = readFileSync('infra-aws/background-jobs.tf', 'utf8');
  for (const name of STORE_WORKER_SETTINGS) assert.ok(infra.includes(`"${name}"`), name);
  const monitoring = readFileSync('infra-aws/background-jobs-monitoring.tf', 'utf8');
  assert.equal((monitoring.match(/"store-imports-v1"/g) || []).length, 2);
});
