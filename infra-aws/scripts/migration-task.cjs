'use strict';

const fs = require('node:fs');

function migrationTask(definition, containerName) {
  const matches = definition.containerDefinitions.filter(c => c.name === containerName);
  if (matches.length !== 1) throw new Error('Unexpected application container');
  const [app] = matches;
  const secrets = app.secrets || [];
  const env = app.environment || [];
  const urls = secrets.filter(s => s.name === 'DATABASE_URL');
  if (urls.length !== 1 || env.some(s => s.name === 'DATABASE_URL') ||
      [...env, ...secrets].some(s => s.name === 'MIGRATION_DATABASE_URL')) {
    throw new Error('Ambiguous database configuration');
  }
  const arn = urls[0].valueFrom;
  if (/\/DATABASE_URL$/.test(arn)) return null;
  if (!/^arn:aws[\w-]*:ssm:[a-z0-9-]+:\d{12}:parameter\/[\w./-]+\/database\/API_URL$/.test(arn) ||
      !/@sha256:[a-f0-9]{64}$/.test(app.image)) {
    throw new Error('Unexpected database reference or image');
  }
  const tls = item => ['DATABASE_SSL_CA_FILE', 'DATABASE_SSL_REJECT_UNAUTHORIZED'].includes(item.name);
  const {networkMode, requiresCompatibilities, cpu, memory, runtimePlatform, executionRoleArn} = definition;
  return {
    family: definition.family + '-migration',
    networkMode, requiresCompatibilities, cpu, memory, runtimePlatform, executionRoleArn,
    containerDefinitions: [{
      name: app.name, image: app.image, essential: true, logConfiguration: app.logConfiguration,
      environment: [{name: 'NODE_ENV', value: 'production'}, ...env.filter(tls)],
      secrets: [{name: 'DATABASE_URL', valueFrom: arn.replace(/API_URL$/, 'MIGRATION_URL')}, ...secrets.filter(tls)],
    }],
  };
}

if (require.main === module) {
  const task = migrationTask(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), process.argv[3]);
  if (task) process.stdout.write(JSON.stringify(task));
}
module.exports = {migrationTask};
