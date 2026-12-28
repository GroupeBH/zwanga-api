'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pinTaskDefinition } = require('./pin-task-definition.cjs');
const { waitForDeployment } = require('./wait-for-ecs-deployment.cjs');
const { copyStoreWorkerSettings } = require('./store-worker-config.cjs');
const exec = promisify(execFile);

async function deployJobs({ aws, cluster, apiService, image, apiRevision, wait = waitForDeployment, log = console.log }) {
  if (!cluster || !apiService?.endsWith('-api')) throw new Error('Invalid ECS context');
  const serviceName = apiService.slice(0, -4) + '-jobs';
  const api = await aws(['ecs', 'describe-task-definition', '--task-definition', apiRevision]);
  const apiContainer = api.taskDefinition.containerDefinitions.find(c => c.name === 'api');
  if (!apiContainer) throw new Error('Missing API container');
  const storeFlag = 'STORE_IMPORTS_BULLMQ_ENABLED';
  const stores = (apiContainer.environment || []).filter(e => e.name === storeFlag);
  if (apiContainer.secrets?.some(e => e.name === storeFlag) || stores.length > 1 ||
      (stores.length && !['true', 'false'].includes(stores[0].value)))
    throw new Error('Invalid Store worker cutover flag');
  const toggle = apiContainer?.secrets?.find(s => s.name === 'BULLMQ_ENABLED');
  let enabled = false;
  if (toggle) {
    const result = await aws(['ssm', 'get-parameter', '--name', toggle.valueFrom, '--with-decryption']);
    if (!['true', 'false'].includes(result.Parameter?.Value)) throw new Error('Invalid jobs cutover flag');
    enabled = result.Parameter.Value === 'true';
  }
  enabled = enabled || stores[0]?.value === 'true';
  const describe = () => aws(['ecs', 'describe-services', '--cluster', cluster, '--services', serviceName]);
  const result = await describe();
  if (!result.services?.length && result.failures?.length === 1 && result.failures[0].reason === 'MISSING') {
    if (enabled) throw new Error('BullMQ enabled but jobs service missing');
    log('Jobs infrastructure not provisioned; existing API cron retained.');
    return;
  }
  if (result.failures?.length || result.services?.length !== 1) throw new Error('Jobs service not available');
  const service = result.services[0];
  if (service.status !== 'ACTIVE' || (enabled && service.desiredCount < 1))
    throw new Error('BullMQ cutover requires an active jobs worker');
  const family = service.taskDefinition.split('/').pop().replace(/:\d+$/, '');
  if (family !== serviceName) throw new Error('Unexpected jobs task family');
  const template = await aws(['ecs', 'describe-task-definition', '--task-definition', family]);
  const definition = pinTaskDefinition(template, 'jobs', image);
  // Keep announcements at the API's existing enablement level, even when the
  // previous worker task template predates this queue. Copy only these flags'
  // reference/value, never JWT, payment credentials or the full API environment.
  const jobsContainer = definition.containerDefinitions.find(c => c.name === 'jobs');
  const database = c => c?.secrets?.find(s => s.name === 'DATABASE_URL')?.valueFrom || '';
  const apiUrl = database(apiContainer);
  if ([apiUrl, database(jobsContainer)].some(value => value.includes('/database/')) &&
      (!apiUrl.endsWith('/database/API_URL') || database(jobsContainer) !== apiUrl.replace(/API_URL$/, 'WORKER_URL'))) {
    throw new Error('Inconsistent API and jobs database roles');
  }
  for (const name of ['APP_UPDATES_ENABLED', 'DIDIT_ADMIN_REVIEW_ENABLED',
      'DIDIT_KYC_ARCHIVE_INDEFINITE_CONFIRMED', 'SAFETY_ADMIN_SMS_ENABLED', 'MOBISHASTRA_PROXY_REQUIRED']) {
    const secret = apiContainer?.secrets?.find(s => s.name === name);
    const value = apiContainer?.environment?.find(s => s.name === name);
    if (!secret && !value && name === 'MOBISHASTRA_PROXY_REQUIRED') continue;
    if (secret && value) throw new Error('Ambiguous jobs business configuration');
    if (value && !['true', 'false'].includes(value.value)) throw new Error('Invalid jobs business flag');
    jobsContainer.secrets = (jobsContainer.secrets || []).filter(s => s.name !== name);
    jobsContainer.environment = (jobsContainer.environment || []).filter(s => s.name !== name);
    if (secret) jobsContainer.secrets.push({ ...secret });
    else jobsContainer.environment.push(value ? { ...value } : { name, value: 'false' });
  }
  const sender = apiContainer.secrets?.find(s => s.name === 'MOBISHASTRA_SENDER_ID');
  if (sender) {
    jobsContainer.secrets = jobsContainer.secrets.filter(s => s.name !== sender.name);
    jobsContainer.environment = jobsContainer.environment.filter(s => s.name !== sender.name);
    jobsContainer.secrets.push({ ...sender });
  }
  // The newly introduced trip-expiry queue needs the same route provider as
  // the API. Older deployed worker templates predate the Terraform allowlist.
  const routesSecret = apiContainer?.secrets?.find(s => s.name === 'GOOGLE_MAPS_API_KEY');
  if (apiContainer?.environment?.some(s => s.name === 'GOOGLE_MAPS_API_KEY'))
    throw new Error('Route provider credential must use an SSM reference');
  jobsContainer.secrets = jobsContainer.secrets.filter(s => s.name !== 'GOOGLE_MAPS_API_KEY');
  jobsContainer.environment = jobsContainer.environment.filter(s => s.name !== 'GOOGLE_MAPS_API_KEY');
  if (routesSecret) jobsContainer.secrets.push({ ...routesSecret });
  // Keep Store import enablement/auth identical across API and workers. This
  // does not grant Google WIF access to the worker role; verify it before cutover.
  copyStoreWorkerSettings(apiContainer, jobsContainer);
  const revision = await aws(['ecs', 'register-task-definition', '--cli-input-json', JSON.stringify(definition)]);
  const arn = revision.taskDefinition?.taskDefinitionArn;
  if (!arn) throw new Error('Jobs revision missing');
  const update = await aws(['ecs', 'update-service', '--cluster', cluster, '--service', serviceName,
    '--task-definition', arn, '--force-new-deployment']);
  const expectedDeployment = update.service?.deployments?.find(d => d.status === 'PRIMARY')?.id;
  if (!service.desiredCount) {
    log('Jobs image pinned; desired count remains zero. No worker started.');
    return;
  }
  await aws(['ecs', 'wait', 'services-stable', '--cluster', cluster, '--services', serviceName]);
  await wait({ expectedDeployment, describeServices: describe, log });
  log(`Jobs worker verified with the same immutable image as the API: ${arn}`);
}
module.exports = { deployJobs };
if (require.main === module) {
  const aws = async args => {
    const { stdout } = await exec('aws', [...args, '--output', 'json', '--no-cli-pager'],
      { timeout: args[1] === 'wait' ? 660_000 : 30_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
    return stdout.trim() ? JSON.parse(stdout) : {};
  };
  deployJobs({ aws, cluster: process.env.ECS_CLUSTER, apiService: process.env.ECS_SERVICE,
    image: process.env.PINNED_IMAGE, apiRevision: process.env.PINNED_TASK_DEFINITION })
    .catch(() => { console.error('Jobs deployment failed; API deployment blocked. Inspect ECS jobs events.'); process.exitCode = 1; });
}
