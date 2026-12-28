const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const yaml = require('js-yaml');
const { migrationTask } = require('../infra-aws/scripts/migration-task.cjs');
const read = path => fs.readFileSync(path, 'utf8');
const prefix = 'arn:aws:ssm:eu-central-1:000000000000:parameter/test/production/';
const app = path => ({
  family: 'test', taskRoleArn: 'api-task', executionRoleArn: 'execution',
  containerDefinitions: [{
    name: 'api', image: 'test@sha256:' + 'a'.repeat(64), portMappings: [{}],
    environment: [{name:'DATABASE_SSL_REJECT_UNAUTHORIZED',value:'true'},{name:'OTHER',value:'unused'}],
    secrets: [{name: 'DATABASE_URL', valueFrom: prefix + path}, {name: 'JWT_SECRET', valueFrom: 'unused'}]
  }, {name:'sidecar'}],
});

test('isolated migration only receives the migration database and TLS settings', () => {
  const task = app('database/API_URL');
  const next = migrationTask(task, 'api');
  assert.equal(next.family,'test-migration');
  assert.equal(next.taskRoleArn,undefined);
  assert.equal(next.executionRoleArn,'execution');
  assert.equal(next.containerDefinitions.length,1);
  const [db] = next.containerDefinitions;
  assert.equal(db.portMappings,undefined);
  assert.equal(db.image,task.containerDefinitions[0].image);
  assert.deepEqual(db.secrets,[{name:'DATABASE_URL',valueFrom:prefix+'database/MIGRATION_URL'}]);
  assert.deepEqual(db.environment.map(v=>v.name),['NODE_ENV','DATABASE_SSL_REJECT_UNAUTHORIZED']);
  assert.equal(task.containerDefinitions[0].secrets[0].valueFrom,prefix+'database/API_URL');
  assert.equal(migrationTask(app('DATABASE_URL'),'api'),null);
  assert.throws(()=>migrationTask(app('database/WORKER_URL'),'api'));
  task.containerDefinitions[0].environment.push({name:'DATABASE_URL',value:'unused'});
  assert.throws(()=>migrationTask(task,'api'));
  const deploy = read('.github/workflows/deploy.yml');
  assert.match(deploy,/PINNED_TASK_DEFINITION: .*outputs\.migration_task_definition/);
  assert.match(deploy,/PINNED_TASK_DEFINITION: .*outputs\.task_definition/);
});

test('untrusted builds receive no publication credentials',()=>{
  const {jobs}=yaml.load(read('.github/workflows/docker-publish.yml'));
  assert.doesNotMatch(JSON.stringify(jobs['verify-pr']),/secrets\.|login-action|dockerhub/i);
  assert.equal(jobs.publish.environment,'dockerhub');
  assert.match(jobs.publish.if, /event_name == 'push'.*refs\/heads\/master/);
  for (const job of Object.values(jobs)) {
    for (const step of job.steps) if (step.uses) assert.match(step.uses, /@[0-9a-f]{40}$/);
  }
});

test('restore requires an explicit window and never gets the runtime database reference',()=>{
  const restore=read('infra-aws/database-import.tf');
  assert.match(restore,/enable_database_restore_task \? 1 : 0/);
  assert.match(restore,/CONFIRM_RESTORE_TARGET/);
  assert.match(restore,/RESTORE_URL/);
  const runner = read('infra-aws/scripts/run-neon-to-rds-import.sh');
  assert.match(runner,/CONFIRM_RESTORE_TARGET/);
  assert.match(runner,/--overrides "\$\{overrides\}"/);
  assert.doesNotMatch(runner,/DATABASE_IMPORT_TASK_DEFINITION/);
  assert.doesNotMatch(restore,/aws_ssm_parameter\.database_url\.arn/);
  assert.match(read('infra-aws/database-access.tf'),/variable "enable_database_restore_task"[^}]+default\s+= false/);
});

test('compose keeps data services on loopback and requires explicit credentials',()=>{
  const text = read('docker-compose.yml');
  const {services} = yaml.load(text);
  for (const [name, service] of Object.entries(services)) {
    if(name!=='api') for (const port of service.ports || []) assert.match(port,/^127\.0\.0\.1:/);
  }
  for(const key of ['REDIS_PASSWORD','DATABASE_PASSWORD','GRAFANA_ADMIN_PASSWORD']) {
    assert.ok(text.includes('${'+key+':?'));
  }
  assert.match(text,/5200\/health\/live/);
});
