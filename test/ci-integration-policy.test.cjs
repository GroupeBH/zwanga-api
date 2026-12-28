const test = require('node:test');
const assert = require('node:assert/strict');
const { globSync, readFileSync } = require('node:fs');
const yaml = require('js-yaml');

// Resolve the simple Node test lists used by verify, including package scripts.
// A mention in a comment or in the deployment job is not test coverage.
function missingNodeTests(commands) {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  const covered = new Set();
  for (const line of commands.split('\n')) {
    const npm = line.trim().match(/^npm run (test:[\w:-]+)$/);
    const command = npm ? scripts[npm[1]] : line.trim();
    if (!command?.startsWith('node --test ')) continue;
    for (const pattern of command.split(/\s+/).slice(2)) {
      if (!pattern.startsWith('test/') || !pattern.endsWith('.test.cjs')) continue;
      for (const path of globSync(pattern)) covered.add(path);
    }
  }
  return globSync('test/**/*.test.cjs').filter(path => !covered.has(path));
}

for (const file of ['deploy.yml', 'deploy-staging.yml']) test(`${file}: integration tests and security checks cannot silently be omitted`, () => {
  const workflow = yaml.load(readFileSync(`.github/workflows/${file}`, 'utf8'));
  const steps = workflow.jobs.verify.steps;
  const deploy = workflow.jobs.deploy ?? workflow.jobs.staging;
  assert.equal(deploy.needs, 'verify');
  assert.equal(workflow.permissions['id-token'], undefined);
  assert.notEqual(workflow.jobs.verify.permissions?.['id-token'], 'write');
  assert.equal(deploy.permissions['id-token'], 'write');
  if (file === 'deploy.yml') {
    const migration = deploy.steps.find(step => step.id === 'migrations').run;
    assert.match(migration, /npm run database:assert-bootstrap:prod && npm run migration:run:prod/);
    assert.doesNotMatch(migration, /stoppedReason|aws logs |echo [^\n]*\$\{(?:run_task_output|task_result)\}/);
  }
  assert.ok(deploy.if.includes(file === 'deploy.yml' ? 'refs/heads/release' : 'refs/heads/staging'));
  assert.ok(!deploy.steps.some(step => /npm (ci|install|run test)/.test(step.run || '')));
  for (const step of [...steps, ...deploy.steps]) {
    if (step.uses && !step.uses.startsWith('./')) assert.match(step.uses, /@[a-f0-9]{40}$/);
    if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false);
  }
  const commands = steps.map(step => step.run || '').join('\n');
  assert.deepEqual(missingNodeTests(commands), [], `${file}: missing Node tests`);
  assert.match(commands, /^\s*npm run test:e2e -- --runInBand\s*$/m);
  assert.match(commands, /^\s*node test\/run-background-jobs-redis\.cjs\s*$/m);
  assert.match(commands, /^\s*node test\/run-location-history-redis\.cjs\s*$/m);
  assert.equal(workflow.env.TZ, 'UTC', 'Node and disposable PostgreSQL must agree on UTC');
  for (const flag of ['INSTALLATION_UPDATES', 'ACCOUNT_LIFECYCLE', 'MIXED_CASH', 'RESILIENCE', 'TRIP_SEARCH', 'PERFORMANCE', 'NEARBY_RING', 'PAID_SUBSIDY', 'ZONES', 'ASSET', 'PRO_CREDIT',
    'MOBILE', 'CO_PASSENGERS', 'DRIVER_QR', 'PAYMENT_ARRIVAL', 'FINANCIAL_RECOVERY', 'ARRIVAL', 'WELCOME_BONUS', 'TOKEN_VALUE', 'REFERRAL', 'KYC_REVIEW', 'AUDIT']) {
    // Verify the actual exported suite list, not an incidental mention in a comment.
    const suiteLoop = commands.match(/for suite in ([^;]+); do\s+echo "\$\{suite\}_TEST_POSTGRES_BIN=\/usr\/lib\/postgresql\/16\/bin" >> "\$\{GITHUB_ENV\}"/);
    assert.ok(suiteLoop && suiteLoop[1].split(/\s+/).includes(flag), flag);
  }
  assert.ok(commands.includes('node test/run-otp-redis.cjs'));
  assert.ok(commands.includes('DISPATCH_TEST_REDIS_PORT=16379'));
  assert.ok(commands.includes('npm audit --omit=dev --audit-level=high'));
  assert.ok(commands.includes('test/terraform-backend.test.cjs'));
  assert.ok(commands.includes('test/load/production-readonly.test.cjs'));
  assert.ok(steps.some(step => step.if?.startsWith('always()') && step.run?.includes('shutdown nosave')));
});

test('legacy deployments require explicit manual activation', () => {
  for (const file of ['main.yml', 'gcloud.yml']) {
    const workflow = yaml.load(readFileSync(`.github/workflows/${file}`, 'utf8'));
    assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
    assert.match(Object.values(workflow.jobs)[0].if, /vars\.LEGACY_\w+_ENABLED == 'true'/);
  }
});
