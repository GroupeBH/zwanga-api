'use strict';
// Explicit disposable PostgreSQL only; never inherit .env, tokens or cloud credentials.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { minimalEnvironment } = require('./load/isolation.cjs');
const root = path.resolve(__dirname, '..');
if (require.main === module) {
  const bin = process.argv[2];
  if (
    !bin ||
    !existsSync(
      path.join(bin, process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl'),
    )
  )
    throw Error('Explicit local PostgreSQL binary directory required');
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, 'node_modules/jest/bin/jest.js'),
      '--runInBand',
      '--runTestsByPath',
      'src/admin/financial-statements/statement.spec.ts',
      'src/admin/financial-statements/statement.postgres.spec.ts',
      '--transform=' +
        JSON.stringify({
          '^.+\\.(t|j)s$': ['ts-jest', { tsconfig: { isolatedModules: true } }],
        }),
      ...process.argv.slice(3),
    ],
    {
      cwd: root,
      windowsHide: true,
      stdio: 'inherit',
      timeout: 240000,
      env: minimalEnvironment({
        NODE_ENV: 'test',
        TZ: 'UTC',
        AWS_EC2_METADATA_DISABLED: 'true',
        AUDIT_TEST_POSTGRES_BIN: path.resolve(bin),
        ...(process.env.FINANCIAL_TEST_BROWSER
          ? { FINANCIAL_TEST_BROWSER: process.env.FINANCIAL_TEST_BROWSER }
          : {}),
        NODE_OPTIONS:
          '--max-old-space-size=1024 --require=' +
          JSON.stringify(
            path.join(root, 'test/financial-statements-network-guard.cjs'),
          ),
      }),
    },
  );
  if (result.error) console.error(result.error.code || 'TEST_PROCESS_FAILED');
  process.exitCode = result.status ?? 1;
}
