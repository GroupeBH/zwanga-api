'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const {
  inspectEnvironment,
  prepareEnvironment,
  assertCurrentBuild,
  startCompiledWorker,
} = require('../scripts/local-jobs.cjs');

test('launcher actually invokes bootstrap once and waits for readiness', async () => {
  let calls = 0;
  let release;
  let finished = false;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  const boot = startCompiledWorker(() => ({
    bootstrap: async () => {
      calls++;
      await ready;
    },
  })).then(() => {
    finished = true;
  });
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(finished, false);
  release();
  await boot;
  assert.equal(finished, true);
});

test('launcher propagates asynchronous bootstrap failure and refuses an old entrypoint', async () => {
  await assert.rejects(
    startCompiledWorker(() => ({
      bootstrap: async () => {
        throw Error('synthetic startup failure');
      },
    })),
    /synthetic startup failure/,
  );
  await assert.rejects(
    startCompiledWorker(() => ({})),
    /bootstrap/,
  );
});

test('launcher rejects a stale compiled worker catalog, handlers or module', () => {
  for (const changed of [
    'jobs.catalog.ts',
    'jobs.handlers.ts',
    'worker.module.ts',
  ]) {
    assert.throws(
      () =>
        assertCurrentBuild('fixture', {
          existsSync: () => true,
          statSync: (file) => ({
            mtimeMs: file.endsWith(changed)
              ? 30
              : file.includes('dist')
                ? 20
                : 10,
          }),
        }),
      /BUILD_REQUIRED/,
    );
  }
});

test('launcher refuses a missing or stale compiled provider before starting any worker', () => {
  const files = {
    existsSync: () => true,
    statSync: (file) => ({ mtimeMs: file.includes('dist') ? 20 : 10 }),
  };
  assert.doesNotThrow(() => assertCurrentBuild('fixture', files));
  assert.throws(
    () => assertCurrentBuild('fixture', { ...files, existsSync: () => false }),
    /BUILD_REQUIRED/,
  );
  assert.throws(
    () =>
      assertCurrentBuild('fixture', {
        ...files,
        statSync: (file) => ({ mtimeMs: file.includes('dist') ? 10 : 20 }),
      }),
    /BUILD_REQUIRED/,
  );
});
const secret = randomBytes(24).toString('hex');
const env = {
  NODE_ENV: 'development',
  DATABASE_HOST: '127.0.0.1',
  BULLMQ_REDIS_URL: 'redis://127.0.0.1:6381/0',
  SMS_MARKETING_ENABLED: 'true',
  SMS_MARKETING_PROVIDER_CONFIRMED: 'true',
  SMS_MARKETING_SENDER_ID: 'TEST',
  SMS_MARKETING_LINK_HOST: 'sms.example.test',
  SMS_MARKETING_OPT_OUT_BASE_URL: 'https://sms.example.test/s/',
  MOBISHASTRA_PROFILE_ID: 'synthetic',
  MOBISHASTRA_PASSWORD: secret,
  MOBISHASTRA_PROXY_URL: 'http://127.0.0.1:13128',
  DIDIT_KYC_ARCHIVE_ENABLED: 'true',
  DIDIT_API_KEY: secret,
  DIDIT_KYC_API_KEY: secret,
  DIDIT_KYC_MEDIA_HOSTS: 'media.example.test',
  DIDIT_KYC_ARCHIVE_RETENTION_DAYS: '1095',
  AWS_S3_PUBLIC_BUCKET: 'false',
  AWS_S3_BUCKET_NAME: 'private-synthetic-test',
  AWS_SECRET_ACCESS_KEY: secret,
};

test('preflight reuses actual business validators and never exposes values', () => {
  assert.deepEqual(inspectEnvironment(env), { local: [], sms: [], didit: [] });
  const result = inspectEnvironment({
    ...env,
    SMS_MARKETING_OPT_OUT_BASE_URL: 'http://localhost:3001/api/v1/sms/optout',
    SMS_MARKETING_LINK_HOST: 'localhost:3001',
    DIDIT_KYC_MEDIA_HOSTS: '',
    MOBISHASTRA_PROXY_URL: '',
  });
  assert.ok(
    result.sms.includes('SMS_MARKETING_HTTPS_OPT_OUT_URL_AND_LINK_HOST'),
  );
  assert.ok(result.sms.includes('MOBISHASTRA_PROXY_URL'));
  assert.ok(result.didit.includes('DIDIT_KYC_MEDIA_HOSTS'));
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(result), /localhost|synthetic/);
});

test('no flag means no paid providers even when .env declares them enabled', () => {
  const result = prepareEnvironment(env);
  assert.equal(result.SMS_MARKETING_ENABLED, 'false');
  assert.equal(result.SMS_MARKETING_PROVIDER_CONFIRMED, 'false');
  assert.equal(result.DIDIT_KYC_ARCHIVE_ENABLED, 'false');
  for (const key of [
    'MOBISHASTRA_PASSWORD',
    'DIDIT_API_KEY',
    'DIDIT_KYC_API_KEY',
    'AWS_S3_BUCKET_NAME',
    'AWS_SECRET_ACCESS_KEY',
  ])
    assert.equal(result[key], '');
  assert.equal(result.TYPEORM_SYNCHRONIZE, 'false');
  assert.equal(result.AWS_EC2_METADATA_DISABLED, 'true');
  assert.equal(env.DIDIT_API_KEY, secret);
});

test('each provider can be selected independently without enabling the other', () => {
  const sms = prepareEnvironment(env, { sms: true });
  assert.equal(sms.SMS_MARKETING_ENABLED, 'true');
  assert.equal(sms.MOBISHASTRA_PASSWORD, secret);
  assert.equal(sms.DIDIT_KYC_ARCHIVE_ENABLED, 'false');
  assert.equal(sms.AWS_S3_BUCKET_NAME, '');
  const didit = prepareEnvironment(env, { didit: true });
  assert.equal(didit.DIDIT_KYC_ARCHIVE_ENABLED, 'true');
  assert.equal(didit.DIDIT_API_KEY, secret);
  assert.equal(didit.SMS_MARKETING_ENABLED, 'false');
  assert.equal(didit.MOBISHASTRA_PASSWORD, '');
});

test('operator-approved direct local SMS removes only the proxy requirement', () => {
  const direct = {
    ...env,
    MOBISHASTRA_PROXY_URL: '',
    MOBISHASTRA_PROXY_REQUIRED: 'false',
  };
  assert.deepEqual(inspectEnvironment(direct).sms, []);
  assert.equal(
    prepareEnvironment(direct, { sms: true }).SMS_MARKETING_ENABLED,
    'true',
  );
  assert.throws(
    () =>
      prepareEnvironment(
        { ...direct, SMS_MARKETING_PROVIDER_CONFIRMED: 'false' },
        { sms: true },
      ),
    /LOCAL_JOBS_BLOCKED/,
  );
  assert.ok(
    inspectEnvironment({ ...direct, NODE_ENV: 'production' }).sms.includes(
      'MOBISHASTRA_PROXY_URL',
    ),
  );
});

test('unapproved SMS, insecure opt-out and invalid Didit are blocked before boot', () => {
  for (const [key, value] of [
    ['SMS_MARKETING_PROVIDER_CONFIRMED', 'false'],
    ['SMS_MARKETING_OPT_OUT_BASE_URL', 'http://localhost:3001/s/'],
    ['MOBISHASTRA_PROXY_URL', ''],
  ])
    assert.throws(
      () => prepareEnvironment({ ...env, [key]: value }, { sms: true }),
      /LOCAL_JOBS_BLOCKED/,
    );
  for (const [key, value] of [
    ['DIDIT_KYC_MEDIA_HOSTS', '*'],
    ['AWS_S3_PUBLIC_BUCKET', 'true'],
    ['DIDIT_KYC_ARCHIVE_RETENTION_DAYS', '-1'],
  ])
    assert.throws(
      () => prepareEnvironment({ ...env, [key]: value }, { didit: true }),
      /LOCAL_JOBS_BLOCKED/,
    );
});

test('remote database, cache, production mode or wrong job Redis never start locally', () => {
  for (const [key, value] of [
    ['DATABASE_HOST', 'remote.example.test'],
    ['DATABASE_URL', 'postgres://hidden'],
    ['BULLMQ_REDIS_URL', 'redis://127.0.0.1:6379'],
    ['BULLMQ_REDIS_URL', 'rediss://remote.test:6381'],
    ['REDIS_URL', 'rediss://remote.test:6379'],
    ['REDIS_HOST', 'remote.test'],
    ['NODE_ENV', 'production'],
  ])
    assert.throws(
      () => prepareEnvironment({ ...env, [key]: value }),
      /LOCAL_JOBS_BLOCKED/,
    );
});
