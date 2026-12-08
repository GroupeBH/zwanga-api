'use strict';

// Local-only entrypoint. --check never starts services or contacts providers.
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const root = path.resolve(__dirname, '..');
require('ts-node').register({
  transpileOnly: true,
  project: path.join(root, 'tsconfig.json'),
});
const { SmsMarketingConfig } = require('../src/sms-marketing/sms.config');
const {
  marketingProxy,
} = require('../src/sms-marketing/mobishastra-marketing.transport');
const {
  archiveConfig,
} = require('../src/users/kyc-evidence/kyc-evidence.policy');

function loadEnvironment() {
  const read = (name) =>
    fs.existsSync(path.join(root, name))
      ? dotenv.parse(fs.readFileSync(path.join(root, name)))
      : {};
  return { ...process.env, ...read('.env'), ...read('.env.jobs.local') };
}

function inspectEnvironment(env) {
  const local = [];
  const sms = [];
  const didit = [];
  const present = (name) => typeof env[name] === 'string' && !!env[name].trim();
  const loopback = (host) =>
    ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
  if (env.NODE_ENV === 'production') local.push('LOCAL_ENVIRONMENT_REQUIRED');
  if (env.DATABASE_URL || !loopback(env.DATABASE_HOST))
    local.push('LOCAL_DATABASE_REQUIRED');
  try {
    const redis = new URL(env.BULLMQ_REDIS_URL);
    if (
      redis.hostname !== '127.0.0.1' ||
      redis.port !== '6381' ||
      redis.protocol !== 'redis:'
    )
      throw Error();
  } catch {
    local.push('LOCAL_JOBS_REDIS_REQUIRED');
  }
  // Some worker dependencies use the application's Redis connection as well.
  if (present('REDIS_URL')) {
    try {
      const redis = new URL(env.REDIS_URL);
      if (!loopback(redis.hostname)) throw Error();
    } catch {
      local.push('LOCAL_APPLICATION_REDIS_REQUIRED');
    }
  }
  if (present('REDIS_HOST') && !loopback(env.REDIS_HOST))
    local.push('LOCAL_APPLICATION_REDIS_REQUIRED');
  const config = { get: (name) => env[name] };
  const marketing = new SmsMarketingConfig(config);
  if (!marketing.approved) sms.push('SMS_MARKETING_PROVIDER_CONFIRMED');
  if (!marketing.sender || marketing.sender.length > 13)
    sms.push('SMS_MARKETING_SENDER_ID');
  if (!marketing.baseUrl)
    sms.push('SMS_MARKETING_HTTPS_OPT_OUT_URL_AND_LINK_HOST');
  for (const name of ['MOBISHASTRA_PROFILE_ID', 'MOBISHASTRA_PASSWORD'])
    if (!present(name)) sms.push(name);
  try {
    marketingProxy(config);
  } catch {
    sms.push('MOBISHASTRA_PROXY_URL');
  }
  if (
    env.MOBISHASTRA_SMS_URL &&
    env.MOBISHASTRA_SMS_URL !== 'https://mshastra.com/sendurl.aspx'
  )
    sms.push('MOBISHASTRA_SMS_URL');
  try {
    void marketing.window;
    void marketing.rate;
    void marketing.dailyLimit;
    void marketing.maxRecipients;
  } catch {
    sms.push('SMS_MARKETING_LIMITS_OR_WINDOW');
  }
  if (!present('DIDIT_API_KEY') && !present('DIDIT_KYC_API_KEY'))
    didit.push('DIDIT_API_KEY');
  if (!present('AWS_S3_BUCKET_NAME')) didit.push('AWS_S3_BUCKET_NAME');
  if (env.AWS_S3_PUBLIC_BUCKET !== 'false')
    didit.push('AWS_S3_PUBLIC_BUCKET_MUST_BE_FALSE');
  if (!present('DIDIT_KYC_MEDIA_HOSTS')) didit.push('DIDIT_KYC_MEDIA_HOSTS');
  if (!present('DIDIT_KYC_ARCHIVE_RETENTION_DAYS'))
    didit.push('DIDIT_KYC_ARCHIVE_RETENTION_DAYS');
  if (
    !archiveConfig({
      get: (name) =>
        name === 'DIDIT_KYC_ARCHIVE_ENABLED' ? 'true' : env[name],
    })
  ) {
    didit.push('DIDIT_ARCHIVE_CONFIGURATION_INCOMPLETE_OR_INVALID');
  }
  return { local, sms, didit };
}

function prepareEnvironment(env, { sms = false, didit = false } = {}) {
  const checks = inspectEnvironment(env);
  const blockers = [
    ...checks.local,
    ...(sms ? checks.sms : []),
    ...(didit ? checks.didit : []),
  ];
  if (blockers.length)
    throw new Error('LOCAL_JOBS_BLOCKED: ' + blockers.join(', '));
  const prepared = {
    ...env,
    NODE_ENV: 'development',
    TYPEORM_SYNCHRONIZE: 'false',
    BULLMQ_ENABLED: 'true',
    AWS_EC2_METADATA_DISABLED: 'true',
    SMS_MARKETING_ENABLED: String(sms),
    DIDIT_KYC_ARCHIVE_ENABLED: String(didit),
  };
  if (!sms) {
    prepared.SMS_MARKETING_PROVIDER_CONFIRMED = 'false';
    prepared.MOBISHASTRA_PASSWORD = '';
  }
  if (!didit) {
    // Purges also run when collection is disabled: remove the bucket too.
    for (const key of [
      'AWS_S3_BUCKET_NAME',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_SESSION_TOKEN',
      'DIDIT_API_KEY',
      'DIDIT_KYC_API_KEY',
    ])
      prepared[key] = '';
  }
  return prepared;
}

function assertCurrentBuild(projectRoot = root, files = fs) {
  const required = [
    ['src/background-jobs/main.ts', 'dist/background-jobs/main.js'],
    [
      'src/background-jobs/worker.module.ts',
      'dist/background-jobs/worker.module.js',
    ],
    [
      'src/background-jobs/jobs.catalog.ts',
      'dist/background-jobs/jobs.catalog.js',
    ],
    [
      'src/background-jobs/jobs.handlers.ts',
      'dist/background-jobs/jobs.handlers.js',
    ],
    [
      'src/sms-marketing/mobishastra-marketing.transport.ts',
      'dist/sms-marketing/mobishastra-marketing.transport.js',
    ],
    ['src/sms-marketing/sms.config.ts', 'dist/sms-marketing/sms.config.js'],
    [
      'src/users/kyc-evidence/kyc-evidence.policy.ts',
      'dist/users/kyc-evidence/kyc-evidence.policy.js',
    ],
  ];
  for (const [source, compiled] of required) {
    const target = path.join(projectRoot, compiled);
    if (
      !files.existsSync(target) ||
      files.statSync(path.join(projectRoot, source)).mtimeMs >
        files.statSync(target).mtimeMs
    ) {
      throw new Error('BUILD_REQUIRED: npm run build');
    }
  }
}

async function startCompiledWorker(
  load = () => require('../dist/background-jobs/main.js'),
) {
  // Importing the entrypoint is intentionally inert (require.main guard).
  // Await boot so startup failures cannot masquerade as a successful launch.
  await load().bootstrap();
}

async function main(args = process.argv.slice(2)) {
  if (args.some((arg) => !['--check', '--sms', '--didit'].includes(arg))) {
    throw new Error(
      'Usage: node scripts/local-jobs.cjs [--check] [--sms] [--didit]',
    );
  }
  const env = loadEnvironment();
  const checks = inspectEnvironment(env);
  const selected = {
    sms: args.includes('--sms'),
    didit: args.includes('--didit'),
  };
  if (args.includes('--check')) {
    // Keys and status only. Never serialize the environment, URLs or error objects.
    console.log(
      JSON.stringify(
        {
          mode: 'check-only',
          checks,
          selected,
          externalConnectivityVerified: false,
          bucketPrivacyVerified: false,
          pendingWorkReviewed: false,
        },
        null,
        2,
      ),
    );
    return checks.local.length ||
      (selected.sms && checks.sms.length) ||
      (selected.didit && checks.didit.length)
      ? 2
      : 0;
  }
  const prepared = prepareEnvironment(env, selected);
  assertCurrentBuild();
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  if (major !== 24 || minor < 22 || (minor === 22 && patch < 1))
    throw new Error('NODE_24_22_1_OR_NEWER_24_REQUIRED');
  process.chdir(root);
  Object.assign(process.env, prepared);
  console.log(
    'Local worker: sms=' +
      selected.sms +
      ', didit=' +
      selected.didit +
      '. Pending jobs may resume.',
  );
  await startCompiledWorker();
  return 0;
}

module.exports = {
  inspectEnvironment,
  prepareEnvironment,
  loadEnvironment,
  assertCurrentBuild,
  startCompiledWorker,
  main,
};
if (require.main === module) {
  void main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      // Only our fixed local diagnostics, never library exceptions with credentials.
      const message = String(error?.message ?? '');
      console.error(
        /^(LOCAL_JOBS_BLOCKED:|BUILD_REQUIRED:|NODE_24_|Usage:)/.test(message)
          ? message
          : 'LOCAL_JOBS_START_FAILED',
      );
      process.exitCode = 1;
    });
}
