const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');

const script = resolve(__dirname, '../infra-aws/scripts/import-env-to-ssm.ps1');
const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const sentinel = 'synthetic-withheld-value-not-a-real-credential';

function run(t, text, { names = ['SMS_MARKETING_ENABLED'], dryRun = true,
  providerFailure = '', overwrite = true, diagnostic = sentinel, failOnName = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'zwanga-ssm-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'fixture.env');
  const callsFile = join(dir, 'mock-calls.jsonl');
  writeFileSync(input, text);
  // A PowerShell function shadows the real aws executable. No AWS request or
  // real credentials are used, even when exercising the non-DryRun path.
  const wrapper = `
    $ErrorActionPreference = 'Stop'
    function global:aws {
      $request = @($args)
      Add-Content -LiteralPath $env:SSM_TEST_CALLS -Value (ConvertTo-Json -InputObject $request -Compress) -Encoding UTF8
      if (-not $env:SSM_TEST_FAIL_ON_NAME -or $request[$request.IndexOf('--name') + 1].EndsWith('/' + $env:SSM_TEST_FAIL_ON_NAME)) {
        if ($env:SSM_TEST_PROVIDER_FAILURE -eq 'throw') { throw $env:SSM_TEST_DIAGNOSTIC }
        if ($env:SSM_TEST_PROVIDER_FAILURE -eq 'stderr' -or $env:SSM_TEST_PROVIDER_FAILURE -eq 'warning') {
          & $env:SSM_TEST_SHELL -NoProfile -NonInteractive -Command '[Console]::Error.WriteLine($env:SSM_TEST_DIAGNOSTIC); exit ([int]$env:SSM_TEST_NATIVE_EXIT)'
          $global:LASTEXITCODE = $LASTEXITCODE
          return
        }
      }
      $global:LASTEXITCODE = 0
      Write-Output $env:SSM_TEST_SENTINEL
    }
    $options = @{
      EnvFile = $env:SSM_TEST_INPUT
      IncludeNames = @($env:SSM_TEST_NAMES -split ',' | Where-Object { $_ })
      DryRun = $env:SSM_TEST_DRY_RUN -eq 'true'
      Overwrite = $env:SSM_TEST_OVERWRITE -eq 'true'
    }
    try { & $env:SSM_TEST_SCRIPT @options } catch {
      [Console]::Error.WriteLine($_.Exception.Message)
      exit 1
    }
  `;
  const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(wrapper, 'utf16le').toString('base64')], {
    encoding: 'utf8', timeout: 20000,
    env: { ...process.env, SSM_TEST_SCRIPT: script, SSM_TEST_INPUT: input,
      SSM_TEST_CALLS: callsFile, SSM_TEST_NAMES: names.join(','),
      SSM_TEST_DRY_RUN: String(dryRun), SSM_TEST_OVERWRITE: String(overwrite),
      SSM_TEST_PROVIDER_FAILURE: providerFailure, SSM_TEST_SENTINEL: sentinel, SSM_TEST_SHELL: shell,
      SSM_TEST_DIAGNOSTIC: diagnostic, SSM_TEST_FAIL_ON_NAME: failOnName,
      SSM_TEST_NATIVE_EXIT: providerFailure === 'warning' ? '0' : '2' },
  });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  const calls = existsSync(callsFile)
    ? readFileSync(callsFile, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
    : [];
  return { status: result.status, output, calls };
}

test('filtered dry-run skips an entire unselected multiline key without leaking its contents', t => {
  const result = run(t, [
    'DIDIT_KYC_ARCHIVE_ENABLED=true',
    'STORE_APPLE_PRIVATE_KEY="synthetic private key header',
    sentinel,
    'SMS_MARKETING_ENABLED=false', // This is key content, never a dotenv assignment.
    'synthetic private key footer"',
    'SMS_MARKETING_ENABLED=true',
  ].join('\n'), { names: ['SMS_MARKETING_ENABLED', 'DIDIT_KYC_ARCHIVE_ENABLED', 'DIDIT_ADMIN_REVIEW_ENABLED'] });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 0);
  assert.match(result.output, /2 variables would be imported/);
  assert.match(result.output, /DIDIT_ADMIN_REVIEW_ENABLED is absent/);
  assert.ok(!result.output.includes(sentinel));
  assert.doesNotMatch(result.output, /STORE_APPLE_PRIVATE_KEY|synthetic private key|Skipping invalid/);
});

test('malformed unselected input is diagnosed by line number only', t => {
  const result = run(t, `${sentinel}\nSMS_MARKETING_ENABLED=true\n`);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /line 1 \(content withheld\)/);
  assert.ok(!result.output.includes(sentinel));
});

test('selected physical multiline values fail before any partial AWS import', t => {
  const result = run(t, `SMS_MARKETING_ENABLED=true\nSELECTED_KEY="${sentinel}\nmore private content"\n`,
    { names: ['SMS_MARKETING_ENABLED', 'SELECTED_KEY'], dryRun: false });
  assert.equal(result.status, 1);
  assert.match(result.output, /SELECTED_KEY spans multiple physical lines/);
  assert.equal(result.calls.length, 0);
  assert.ok(!result.output.includes(sentinel));
});

test('unterminated unselected multiline values also fail closed before writes', t => {
  const result = run(t, `SMS_MARKETING_ENABLED=true\nUNSELECTED_KEY="${sentinel}\n`, { dryRun: false });
  assert.equal(result.status, 1);
  assert.match(result.output, /Unterminated quoted dotenv value at line 2/);
  assert.equal(result.calls.length, 0);
  assert.ok(!result.output.includes(sentinel));
});

test('duplicate selected names fail before writes instead of creating intermediate SSM versions', t => {
  const result = run(t, 'SMS_MARKETING_ENABLED=true\nSMS_MARKETING_ENABLED=false\n', { dryRun: false });
  assert.equal(result.status, 1);
  assert.match(result.output, /Duplicate selected variable/);
  assert.equal(result.calls.length, 0);
});

test('mock import preserves quoted values, escapes and comments while importing only selected names', t => {
  const result = run(t, [
    'export SMS_MARKETING_ENABLED=true # approved flag',
    `SYNTHETIC_KEY="first\\n${sentinel}\\nlast" # ignored`,
    'SYNTHETIC_HASH="hash#inside"',
    'SYNTHETIC_SINGLE=\'literal\\ntext\' # ignored',
    'UNSELECTED=never sent',
  ].join('\n'), { names: ['SMS_MARKETING_ENABLED', 'SYNTHETIC_KEY', 'SYNTHETIC_HASH', 'SYNTHETIC_SINGLE'], dryRun: false });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 4);
  const values = result.calls.map(args => args[args.indexOf('--value') + 1]);
  assert.deepEqual(values, ['true', `first\n${sentinel}\nlast`, 'hash#inside', 'literal\\ntext']);
  for (const args of result.calls) {
    assert.equal(args[args.indexOf('--type') + 1], 'SecureString');
    assert.equal(args[args.indexOf('--key-id') + 1], 'alias/zwanga-api-production-application');
    assert.equal(args[args.indexOf('--region') + 1], 'eu-central-1');
    assert.ok(args.includes('--overwrite'));
    assert.ok(args[args.indexOf('--name') + 1].startsWith('/zwanga-api/production/env/'));
  }
  assert.ok(!result.output.includes(sentinel));
});

test('empty, absent and Terraform-owned values are not written even when explicitly selected', t => {
  const result = run(t, 'EMPTY=\nDATABASE_URL=synthetic\nJWT_SECRET=synthetic\nAWS_S3_BUCKET_NAME=synthetic\n',
    { names: ['EMPTY', 'ABSENT', 'DATABASE_URL', 'JWT_SECRET', 'AWS_S3_BUCKET_NAME'], dryRun: false });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 0);
  assert.match(result.output, /ABSENT is absent/);
  assert.match(result.output, /Skipping EMPTY/);
  assert.match(result.output, /Terraform manages it/);
});

test('provider exceptions do not echo submitted values', t => {
  const result = run(t, `SMS_MARKETING_ENABLED=${sentinel}\n`, { dryRun: false, providerFailure: 'throw' });
  assert.equal(result.status, 1);
  assert.match(result.output, /provider output withheld/);
  assert.ok(!result.output.includes(sentinel));
});

test('native provider stderr is withheld when an AWS command fails', t => {
  const result = run(t, `SMS_MARKETING_ENABLED=${sentinel}\n`, { dryRun: false, providerFailure: 'stderr' });
  assert.equal(result.status, 1);
  assert.match(result.output, /provider output withheld/);
  assert.ok(!result.output.includes(sentinel));
});

test('a native stderr warning with exit zero does not turn a successful import into failure', t => {
  const result = run(t, 'SMS_MARKETING_ENABLED=false\n', { dryRun: false, providerFailure: 'warning' });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /Imported 1 variables into SSM/);
  assert.ok(!result.output.includes(sentinel));
});

for (const code of ['ThrottlingException', 'AccessDeniedException', 'ExpiredToken', 'ParameterAlreadyExists']) {
  test(`AWS ${code} is reported without the provider message or submitted value`, t => {
    const result = run(t, `SMS_MARKETING_ENABLED=${sentinel}\n`, { dryRun: false, providerFailure: 'stderr',
      diagnostic: `An error occurred (${code}) when calling the PutParameter operation: ${sentinel}` });
    assert.equal(result.status, 1);
    assert.ok(result.output.includes(`[${code}]`));
    assert.ok(!result.output.includes(sentinel));
    assert.equal(result.calls.length, 1); // No retry of an uncertain write.
  });
}

test('an unrecognized provider error code cannot become a secret exfiltration channel', t => {
  const injectedCode = 'SyntheticPrivateCodeMustNotBeLogged';
  const result = run(t, 'SMS_MARKETING_ENABLED=false\n', { dryRun: false, providerFailure: 'stderr',
    diagnostic: `An error occurred (${injectedCode}) when calling PutParameter: ${sentinel}` });
  assert.equal(result.status, 1);
  assert.match(result.output, /\[AWS_ERROR\]/);
  assert.ok(!result.output.includes(injectedCode));
  assert.ok(!result.output.includes(sentinel));
});

test('a network failure reports only its fixed category, never the endpoint URL', t => {
  const result = run(t, 'SMS_MARKETING_ENABLED=false\n', { dryRun: false, providerFailure: 'stderr',
    diagnostic: `Could not connect to the endpoint URL: https://${sentinel}.invalid/` });
  assert.equal(result.status, 1);
  assert.match(result.output, /\[ENDPOINT_UNREACHABLE\]/);
  assert.ok(!result.output.includes(sentinel));
});

test('partial imports report their confirmed count and stop without retry or rollback', t => {
  const result = run(t, 'SMS_MARKETING_ENABLED=false\nSMS_MARKETING_DAILY_LIMIT=20000\nDIDIT_ADMIN_REVIEW_ENABLED=false\n', {
    names: ['SMS_MARKETING_ENABLED', 'SMS_MARKETING_DAILY_LIMIT', 'DIDIT_ADMIN_REVIEW_ENABLED'],
    dryRun: false, providerFailure: 'stderr', failOnName: 'SMS_MARKETING_DAILY_LIMIT',
    diagnostic: `An error occurred (ThrottlingException) when calling PutParameter: ${sentinel}`,
  });
  assert.equal(result.status, 1);
  assert.equal(result.calls.length, 2);
  assert.match(result.output, /1 parameter\(s\) confirmed imported before this failure/);
  assert.ok(!result.output.includes(sentinel));
});

test('invalid quoted suffixes fail closed without echoing their value', t => {
  const result = run(t, `SMS_MARKETING_ENABLED="true"${sentinel}\n`, { dryRun: false });
  assert.equal(result.status, 1);
  assert.equal(result.calls.length, 0);
  assert.ok(!result.output.includes(sentinel));
});

test('explicit no-overwrite is preserved', t => {
  const result = run(t, 'SMS_MARKETING_ENABLED=false', { dryRun: false, overwrite: false });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 1);
  assert.ok(!result.calls[0].includes('--overwrite'));
});
