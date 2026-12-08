'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { spawnSync } = require('node:child_process');

const read = file => readFileSync(resolve(__dirname, '..', file), 'utf8');
const source = read('infra-aws/database-import.tf');
// Optional local Linux replay from Windows, without installing Node in WSL.
const wslDistro = process.platform === 'win32' && process.env.TERRAFORM_IMPORT_TEST_WSL_DISTRO;
const shell = wslDistro
  ? resolve(process.env.SystemRoot, 'System32/wsl.exe')
  : process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/sh.exe' : '/bin/sh';

// This intentionally checks a narrow HCL contract, not a general HCL parser.
// Terraform validate and an isolated Terraform console check complement it.
function renderedCommand(hcl) {
  const heredoc = hcl.match(/database_import_command\s*=\s*<<-EOT\r?\n([\s\S]*?)^EOT\r?$/m);
  assert.ok(heredoc, 'Database import heredoc missing');
  const command = hcl.match(/command\s*=\s*\["sh",\s*"-ec",\s*replace\(local\.database_import_command,\s*("(?:[^"\\]|\\.)*"),\s*("(?:[^"\\]|\\.)*")\)\]/);
  assert.ok(command, 'The ECS command must normalize the heredoc, not depend on checkout line endings');
  const from = JSON.parse(command[1]);
  const to = JSON.parse(command[2]);
  assert.equal(from, '\r\n');
  assert.equal(to, '\n');
  assert.doesNotMatch(heredoc[1], /(?<!\$)\$\{/, 'New Terraform interpolation requires a real HCL rendering test');
  return ['sh', '-ec', heredoc[1].replaceAll(from, to).replaceAll('$${', '${')];
}

function runShell(args) {
  assert.ok(existsSync(shell), 'These tests require /bin/sh or the Git for Windows POSIX shell');
  // No dotenv, AWS credentials, URLs or inherited database configuration.
  const result = spawnSync(shell, wslDistro ? ['-d', wslDistro, '--exec', '/bin/sh', ...args] : args, {
    encoding: 'utf8', timeout: 10_000, windowsHide: true,
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, 'Shell check interrupted');
  return result;
}

const lfSource = source.replaceAll('\r\n', '\n');
const crlfSource = lfSource.replaceAll('\n', '\r\n');

test('ECS import commands are identical for LF and Windows CRLF checkouts', () => {
  const lf = renderedCommand(lfSource);
  const crlf = renderedCommand(crlfSource);
  assert.deepEqual(crlf, lf);
  const script = JSON.parse(JSON.stringify(crlf))[2];
  assert.doesNotMatch(script, /\r/);
  assert.match(script, /^set -eu\n/);
  assert.ok(script.includes('${NEON_DATABASE_URL:?NEON_DATABASE_URL is required}'));
  assert.ok(script.includes('${DATABASE_URL:?DATABASE_URL is required}'));
  assert.match(script, /pg_restore \\\n\s+--dbname "\$\{DATABASE_URL\}" \\\n/);
  assert.match(script, /--exit-on-error \\\n\s+--single-transaction \\\n/);
});

for (const [label, hcl] of [['LF', lfSource], ['CRLF', crlfSource]]) {
  test(`${label}: rendered import has valid shell syntax without executing any database command`, () => {
    const [, , script] = renderedCommand(hcl);
    // -n parses the full script but executes NOTHING, including substitutions.
    const result = runShell(['-n', '-c', script]);
    assert.equal(result.status, 0, result.stderr);
  });
}

test('Linux sh rejects the original CRLF synthetic prologue', {
  skip: process.platform === 'win32' && !wslDistro ? 'Git for Windows tolerates CRLF; this negative control runs on Linux CI or WSL' : false,
}, () => {
  const broken = runShell(['-ec', 'set -eu\r\nprintf "synthetic-ok\\n"\r\n']);
  assert.notEqual(broken.status, 0, 'The unnormalized CRLF regression must be detected');
});

test('normalized CRLF prologue and shell line continuations work', () => {
  // Only the first line from the rendered script is executed. Never run the import.
  const firstLine = renderedCommand(crlfSource)[2].split('\n')[0];
  assert.equal(firstLine, 'set -eu');
  const fixed = runShell(['-ec', firstLine + '\nprintf "%s\\n" \\\n  "synthetic-ok"\n']);
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.equal(fixed.stdout, 'synthetic-ok\n');
});

test('both deployment pipelines run the database import rendering guard', () => {
  for (const file of ['.github/workflows/deploy.yml', '.github/workflows/deploy-staging.yml']) {
    assert.ok(read(file).split('\n').some(line => /^\s*node --test\s/.test(line)
      && line.split(/\s+/).includes('test/terraform-database-import.test.cjs')), file);
  }
});
