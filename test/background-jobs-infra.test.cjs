const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { estimate } = require('../infra-aws/scripts/capacity-cost.cjs');
const { deployJobs } = require('../infra-aws/scripts/deploy-jobs.cjs');
const profile = require('../infra-aws/profiles/capacity-175.tfvars.json');
const hcl = readFileSync('infra-aws/background-jobs.tf', 'utf8');

test('every catalog queue has backlog and failure alarms; worker receives the existing announcements flag', () => {
  const catalog = readFileSync('src/background-jobs/jobs.catalog.ts', 'utf8');
  const queues = [...catalog.matchAll(/name: '([^']+)'/g)].map(match => match[1]);
  assert.ok(queues.includes('app-updates-v1'));
  assert.ok(queues.includes('ongoing-trip-expiry-v1'));
  const alarms = readFileSync('infra-aws/background-jobs-monitoring.tf', 'utf8');
  for (const resource of ['jobs_backlog', 'jobs_failed']) {
    const block = alarms.split(`resource "aws_cloudwatch_metric_alarm" "${resource}"`)[1].split('alarm_name')[0];
    for (const queue of queues) assert.ok(block.includes('"' + queue + '"'), queue + ' lacks ' + resource);
  }
  const secrets = hcl.split('jobs_secret_allowlist = toset([')[1].split('])')[0];
  assert.match(secrets, /"APP_UPDATES_ENABLED"/);
  assert.match(secrets, /"GOOGLE_MAPS_API_KEY"/);
});

test('profile reviews need no dedicated flag and retain per-queue monitoring without new compute', () => {
  const secrets = hcl.split('jobs_secret_allowlist = toset([')[1].split('])')[0];
  assert.doesNotMatch(secrets, /"PROFILE_NAME_REVIEW_ENABLED"/);
  const alarms = readFileSync('infra-aws/background-jobs-monitoring.tf', 'utf8');
  for (const resource of ['jobs_backlog', 'jobs_failed']) {
    const block = alarms.split(`resource "aws_cloudwatch_metric_alarm" "${resource}"`)[1].split('alarm_name')[0];
    assert.match(block, /"profile-name-review-v1"/);
  }
  assert.equal((hcl.match(/resource "aws_ecs_service"/g) || []).length, 1);
  for (const file of ['.env.example', '.env.production.example',
    'src/users/profile-name/profile-name-review.service.ts', 'src/notifications/notifications.service.ts'])
    assert.doesNotMatch(readFileSync(file, 'utf8'), /PROFILE_NAME_REVIEW_ENABLED/);
});
test('dedicated replicated noeviction Redis and worker are opt-in; existing cache unchanged', () => {
  assert.match(hcl, /name\s*=\s*"maxmemory-policy"\s+value\s*=\s*"noeviction"/);
  assert.match(hcl, /num_cache_clusters\s*=\s*2/);
  assert.match(hcl, /transit_encryption_mode\s*=\s*"required"/);
  assert.match(hcl, /snapshot_retention_limit\s*=\s*7/);
  assert.match(hcl, /variable "enable_background_jobs_infra"\s*\{\s*type\s*=\s*bool\s*default\s*=\s*false/);
  assert.match(hcl, /desired_count\s*=\s*var.background_jobs_desired_count/);
  assert.match(hcl, /dist\/background-jobs\/main\.js/);
  assert.doesNotMatch(hcl, /load_balancer\s*\{/);
  const secrets = hcl.split('jobs_secret_allowlist = toset([')[1].split('])')[0];
  assert.doesNotMatch(secrets, /JWT_SECRET|JWT_REFRESH_SECRET|FLEXPAY|PAWAPAY/);
  assert.match(readFileSync('infra-aws/redis.tf', 'utf8'), /parameter_group_name\s*=\s*"default.valkey7"/);
});
test('optional preparation does not silently enable a billable worker or API cutover', () => {
  const p = require('../infra-aws/profiles/background-jobs.prepare.tfvars.json');
  assert.equal(p.background_jobs_desired_count, 0); assert.equal(p.enable_background_jobs, false);
  const old = estimate();
  const prepared = estimate({}, { ...profile, ...p });
  const active = estimate({}, { ...profile, ...p, background_jobs_desired_count: 1 });
  assert.ok(prepared.estimatedUsd > old.estimatedUsd + 20);
  assert.ok(active.estimatedUsd > old.estimatedUsd + 35);
  assert.equal(active.withinIllustrativeBudget, false);
  assert.equal(active.capacityValidated, false);
});
function scenario({ enabled = false, missing = false, desired = 1, failedWait = false, updateSecret, updateValue } = {}) {
  const calls = [];
  const taskDefinition = { family: 'project-production-jobs', containerDefinitions: [{ name: 'jobs', image: 'old' }] };
  const service = { status: 'ACTIVE', desiredCount: desired, taskDefinition: 'arn:aws:ecs:r:a:task-definition/project-production-jobs:1' };
  return {
    calls,
    options: {
      cluster: 'project-production-cluster', apiService: 'project-production-api', apiRevision: 'api:2',
      image: 'example.invalid/repo@sha256:' + 'a'.repeat(64), log: () => {},
      wait: async () => { if (failedWait) throw new Error('rollback'); },
      aws: async args => {
        calls.push(args);
        if (args[1] === 'describe-task-definition' && args[3] === 'api:2')
          return { taskDefinition: { containerDefinitions: [{ name: 'api', secrets: [{ name: 'BULLMQ_ENABLED', valueFrom: 'flag' }, ...(updateSecret ? [{ name: 'APP_UPDATES_ENABLED', valueFrom: updateSecret }] : [])], environment: updateValue === undefined ? [] : [{ name: 'APP_UPDATES_ENABLED', value: updateValue }] }] } };
        if (args[0] === 'ssm') return { Parameter: { Value: String(enabled) } };
        if (args[1] === 'describe-services') return missing ? { services: [], failures: [{ reason: 'MISSING' }] } : { services: [service] };
        if (args[1] === 'describe-task-definition') return { taskDefinition };
        if (args[1] === 'register-task-definition') return { taskDefinition: { taskDefinitionArn: 'new-worker:3' } };
        if (args[1] === 'update-service') return { service: { deployments: [{ status: 'PRIMARY', id: 'ecs-svc/123' }] } };
        return {};
      },
    },
  };
}
test('CI skips absent worker only while API legacy mode remains enabled', async () => {
  const off = scenario({ missing: true }); await deployJobs(off.options);
  assert.equal(off.calls.some(args => args[1] === 'update-service'), false);
  const on = scenario({ missing: true, enabled: true });
  await assert.rejects(deployJobs(on.options), /missing/);
});
test('CI refuses cutover to a stopped worker', async () => {
  const s = scenario({ enabled: true, desired: 0 });
  await assert.rejects(deployJobs(s.options), /active jobs worker/);
  assert.equal(s.calls.some(args => args[1] === 'update-service'), false);
});
test('Stores-only cutover requires its worker even while other crons run on the API', async () => {
  for (const settings of [{ missing: true }, { desired: 0 }]) {
    const s = scenario(settings);
    const aws = s.options.aws;
    s.options.aws = async args => {
      const result = await aws(args);
      if (args[1] === 'describe-task-definition' && args[3] === 'api:2')
        result.taskDefinition.containerDefinitions[0].environment.push({ name: 'STORE_IMPORTS_BULLMQ_ENABLED', value: 'true' });
      return result;
    };
    await assert.rejects(deployJobs(s.options), /missing|active jobs worker/);
    assert.equal(s.calls.some(args => args[1] === 'register-task-definition'), false);
  }
});
test('CI pins exactly the API digest without changing scale and verifies rollout', async () => {
  const s = scenario({ enabled: true }); await deployJobs(s.options);
  const registration = s.calls.find(args => args[1] === 'register-task-definition');
  assert.equal(JSON.parse(registration[3]).containerDefinitions[0].image, s.options.image);
  assert.equal(s.calls.some(args => args.includes('--desired-count')), false);
  const failed = scenario({ failedWait: true });
  await assert.rejects(deployJobs(failed.options), /rollback/);
});
test('CI order is migrations, worker, then API; dedicated Redis test is mandatory', () => {
  const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.ok(workflow.indexOf('id: migrations') < workflow.indexOf('run: node infra-aws/scripts/deploy-jobs.cjs'));
  assert.ok(workflow.indexOf('run: node infra-aws/scripts/deploy-jobs.cjs') < workflow.indexOf('id: deploy'));
  assert.match(workflow, /run: node test\/run-background-jobs-redis.cjs/);
});

test('CI keeps the existing API app-update configuration when rolling out the new queue', async () => {
  for (const config of [{ updateSecret: 'test-update-flag-arn' }, { updateValue: 'true' }, {}]) {
    const s = scenario(config); await deployJobs(s.options);
    const registration = s.calls.find(args => args[1] === 'register-task-definition');
    const worker = JSON.parse(registration[3]).containerDefinitions[0];
    const disabled = ['DIDIT_ADMIN_REVIEW_ENABLED', 'DIDIT_KYC_ARCHIVE_INDEFINITE_CONFIRMED',
      'SAFETY_ADMIN_SMS_ENABLED'].map(name => ({ name, value: 'false' }));
    if (config.updateSecret) {
      assert.deepEqual(worker.secrets, [{ name: 'APP_UPDATES_ENABLED', valueFrom: config.updateSecret }]);
      assert.deepEqual(worker.environment, disabled);
    } else {
      assert.deepEqual(worker.environment, [{ name: 'APP_UPDATES_ENABLED', value: config.updateValue ?? 'false' }, ...disabled]);
      assert.deepEqual(worker.secrets, []);
    }
  }
  const s = scenario({ updateSecret: 'test-arn', updateValue: 'true' });
  await assert.rejects(deployJobs(s.options), /Ambiguous/);
  assert.equal(s.calls.some(args => args[1] === 'register-task-definition'), false);
});

test('worker follows SOS and retention parameters without inheriting API secrets', async () => {
  const s = scenario();
  const original = s.options.aws;
  const names = ['DIDIT_KYC_ARCHIVE_INDEFINITE_CONFIRMED', 'SAFETY_ADMIN_SMS_ENABLED',
    'MOBISHASTRA_PROXY_REQUIRED', 'MOBISHASTRA_SENDER_ID'];
  s.options.aws = async args => {
    const result = await original(args);
    if (args[1] === 'describe-task-definition' && args[3] === 'api:2') {
      const container = result.taskDefinition.containerDefinitions[0];
      for (const name of [...names, 'JWT_SECRET']) container.secrets.push({ name, valueFrom: 'ref-' + name });
    }
    return result;
  };
  await deployJobs(s.options);
  const worker = JSON.parse(s.calls.find(args => args[1] === 'register-task-definition')[3]).containerDefinitions[0];
  for (const name of names) {
    assert.ok(hcl.includes('"' + name + '"'));
    assert.deepEqual(worker.secrets.filter(s => s.name === name), [{name, valueFrom: 'ref-' + name}]);
    assert.equal(worker.environment.some(s => s.name === name), false);
  }
  assert.equal(worker.secrets.some(s => s.name === 'JWT_SECRET'), false);
});

test('deployment stops if isolated API and jobs use the same database role', async () => {
  const s = scenario();
  const original = s.options.aws;
  s.options.aws = async args => {
    const result = await original(args);
    if (args[1] === 'describe-task-definition') {
      const container = result.taskDefinition.containerDefinitions[0];
      container.secrets = [{name:'DATABASE_URL',valueFrom:'test/database/API_URL'}];
    }
    return result;
  };
  await assert.rejects(deployJobs(s.options), /database roles/);
  assert.equal(s.calls.some(args => args[1] === 'register-task-definition'), false);
});

test('worker arbitration follows API configuration, never a stale enabled worker template', async () => {
  for (const configured of [undefined, { value: 'false' }, { value: 'true' }, { valueFrom: 'test-review-flag' }]) {
    const s = scenario();
    const original = s.options.aws;
    s.options.aws = async args => {
      const result = await original(args);
      if (args[1] === 'describe-task-definition') {
        const container = result.taskDefinition.containerDefinitions[0];
        if (args[3] === 'api:2' && configured) {
          const key = configured.valueFrom ? 'secrets' : 'environment';
          container[key].push({ name: 'DIDIT_ADMIN_REVIEW_ENABLED', ...configured });
        } else if (args[3] !== 'api:2') {
          container.environment = [{ name: 'DIDIT_ADMIN_REVIEW_ENABLED', value: 'true' }];
        }
      }
      return result;
    };
    await deployJobs(s.options);
    const worker = JSON.parse(s.calls.find(args => args[1] === 'register-task-definition')[3]).containerDefinitions[0];
    const flags = [...worker.secrets, ...worker.environment].filter(v => v.name === 'DIDIT_ADMIN_REVIEW_ENABLED');
    assert.deepEqual(flags, [{ name: 'DIDIT_ADMIN_REVIEW_ENABLED', ...(configured ?? { value: 'false' }) }]);
  }
  assert.match(hcl, /"DIDIT_ADMIN_REVIEW_ENABLED"/);
  assert.match(readFileSync('infra-aws/ecs.tf', 'utf8'), /DIDIT_ADMIN_REVIEW_ENABLED\s*=\s*"false"/);
});

test('new route-based queue receives only the API maps SSM reference, never payment or JWT credentials', async () => {
  const s = scenario();
  const original = s.options.aws;
  s.options.aws = async args => {
    const result = await original(args);
    if (args[1] === 'describe-task-definition' && args[3] === 'api:2')
      result.taskDefinition.containerDefinitions[0].secrets.push(
        { name: 'GOOGLE_MAPS_API_KEY', valueFrom: 'test-maps-reference' },
        { name: 'JWT_SECRET', valueFrom: 'must-not-copy' },
      );
    return result;
  };
  await deployJobs(s.options);
  const worker = JSON.parse(s.calls.find(args => args[1] === 'register-task-definition')[3]).containerDefinitions[0];
  assert.deepEqual(worker.secrets, [{ name: 'GOOGLE_MAPS_API_KEY', valueFrom: 'test-maps-reference' }]);
});
