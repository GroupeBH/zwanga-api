'use strict';
const path = require('node:path');
const { existsSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { minimalEnvironment } = require('./load/isolation.cjs');
const root = path.resolve(__dirname, '..');
const bin = process.argv[2];
if (!bin || !existsSync(path.join(bin, process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl')))
  throw Error('Explicit local PostgreSQL binary directory required (PostGIS for lifecycle tests)');
const result = spawnSync(process.execPath, [
  path.join(root, 'node_modules/jest/bin/jest.js'), '--runInBand', '--runTestsByPath',
  'src/database/registration-phone-postgres.spec.ts',
  'src/users/account-lifecycle-postgres.spec.ts',
  'src/users/registration-phone.policy.spec.ts',
  'src/users/users.service.otp.spec.ts',
  'src/auth/driver-signup.spec.ts',
  'src/common/filters/api-exception.filter.spec.ts',
  'src/admin/admin-deleted-account.spec.ts',
  '--transform=' + JSON.stringify({ '^.+\\.(t|j)s$': ['ts-jest', { tsconfig: { isolatedModules: true } }] }),
  ...process.argv.slice(3),
], {
  cwd: root, windowsHide: true, stdio: 'inherit', timeout: 480000,
  env: minimalEnvironment({
    NODE_ENV: 'test', TZ: 'UTC', AWS_EC2_METADATA_DISABLED: 'true',
    PHONE_REGISTRATION_TEST_POSTGRES_BIN: path.resolve(bin),
    ACCOUNT_LIFECYCLE_TEST_POSTGRES_BIN: path.resolve(bin),
    NODE_OPTIONS: '--max-old-space-size=1024 --require=' + JSON.stringify(path.join(root, 'test/account-phone-network-guard.cjs')),
  }),
});
if (result.error) console.error(result.error.code || 'TEST_PROCESS_FAILED');
process.exitCode = result.status ?? 1;
