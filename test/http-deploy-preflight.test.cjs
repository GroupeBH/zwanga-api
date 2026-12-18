const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { pinTaskDefinition } = require('../infra-aws/scripts/pin-task-definition.cjs');
const image = `example.invalid/api@sha256:${'a'.repeat(64)}`;
function pin(value, extra = {}) {
  const container = { name: 'api', environment: value === undefined ? [] : [{ name: 'TRUSTED_PROXY_CIDRS', value }], ...extra };
  return pinTaskDefinition({ taskDefinition: { family: 'api', containerDefinitions: [container] } }, 'api', image, { requireTrustedProxy: true });
}
test('refuses missing, global, ambiguous or malformed trust without exposing values', () => {
  for (const value of [undefined, '', 'true', '1', '0.0.0.0/0', '::/0', '10.0.0.0/33', '10.0.0.1/24/extra', 'do-not-log-this-value']) {
    assert.throws(() => pin(value), err => err.message.includes('deployment blocked') && !err.message.includes('do-not-log-this-value'));
  }
  assert.throws(() => pin('10.0.0.0/24', { secrets: [{ name: 'TRUSTED_PROXY_CIDRS', valueFrom: 'not-logged' }] }));
});
test('accepts reviewed explicit subnets and retains immutable image pinning', () => {
  assert.equal(pin('10.0.1.0/24, 10.0.2.0/24').containerDefinitions[0].image, image);
  assert.equal(pin('fd00::/64').containerDefinitions[0].image, image);
});
test('non-HTTP workers do not acquire a proxy requirement', () => {
  assert.doesNotThrow(() => pinTaskDefinition({ taskDefinition: { family: 'jobs', containerDefinitions: [{ name: 'jobs' }] } }, 'jobs', image));
});
test('production workflow enables preflight before registering the candidate', () => {
  const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.match(workflow, /pin-task-definition\.cjs[^\n]+--require-trusted-proxy/);
  assert.ok(workflow.indexOf('--require-trusted-proxy') < workflow.indexOf('aws ecs register-task-definition'));
});
