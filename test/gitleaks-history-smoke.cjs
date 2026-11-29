// Actual pinned-scanner regression: no network, real credentials or project Git writes.
// node test/gitleaks-history-smoke.cjs /absolute/path/to/gitleaks
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const {
  mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, dirname, basename } = require('node:path');
const { forbiddenPath } = require('../scripts/security/check-sensitive-artifacts.cjs');

function reviewedFindings(text) {
  const fingerprints = text.split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  assert.ok(fingerprints.length > 0, 'Reviewed fingerprints must be present');
  assert.equal(new Set(fingerprints).size, fingerprints.length, 'No duplicate exceptions');
  return fingerprints.map(fingerprint => {
    const match = /^([a-f0-9]{40}):([^:\s\\*?!\[\]]+):(generic-api-key|private-key):([1-9]\d*)$/.exec(fingerprint);
    assert.ok(match, 'Only full commit:path:rule:line fingerprints are permitted');
    const [, commit, file, rule, line] = match;
    assert.ok(!file.startsWith('/') && !file.split('/').some(part => part === '.' || part === '..'),
      'Exception paths must stay inside the repository');
    assert.ok(!forbiddenPath(file), 'Sensitive artifacts must never be excepted');
    assert.ok(Number(line) <= 10000, 'Unexpected historical line number');
    return { fingerprint, commit, file, rule, line: Number(line) };
  });
}

function run(executable) {
  assert.ok(executable, 'Provide the path to the verified Gitleaks binary');
  const scanner = resolve(executable);
  const ignorePath = resolve(__dirname, '../.gitleaksignore');
  const ignoreText = readFileSync(ignorePath, 'utf8');
  const reviewed = reviewedFindings(ignoreText);
  const tempRoot = realpathSync(tmpdir());
  const scratch = mkdtempSync(join(tempRoot, 'zwanga-gitleaks-history-'));
  const repo = join(scratch, 'repo');
  const report = join(scratch, 'redacted.json');
  const probeIgnore = join(scratch, 'probe.ignore');
  // Isolate synthetic Git commits from developer hooks, signing and scanner overrides.
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(scratch, 'empty.gitconfig') };
  for (const key of Object.keys(env)) {
    if (/^GITLEAKS_/i.test(key) || /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG(?:_|$))/i.test(key)) delete env[key];
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(scratch, 'empty.gitconfig');
  const secrets = [];
  function git(...args) {
    const result = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, 'Synthetic Git operation failed; output withheld');
  }
  function scan(ignore = ignorePath) {
    const result = spawnSync(scanner, ['git', '.', '--redact=100', '--no-banner', '--log-level=error',
      '--ignore-gitleaks-allow', `--gitleaks-ignore-path=${ignore}`, '--max-archive-depth=3',
      '--max-decode-depth=3', '--log-opts=--all --full-history', '--report-format=json', `--report-path=${report}`],
    { cwd: repo, env, encoding: 'utf8', timeout: 60000 });
    assert.ok(result.status === 0 || result.status === 1, 'Scanner execution failed; output withheld');
    const json = readFileSync(report, 'utf8');
    for (const secret of secrets) {
      assert.ok(!(result.stdout || '').includes(secret), 'Scanner stdout must stay redacted');
      assert.ok(!(result.stderr || '').includes(secret), 'Scanner stderr must stay redacted');
      assert.ok(!json.includes(secret), 'Scanner report must stay redacted');
    }
    const findings = JSON.parse(json);
    assert.ok(Array.isArray(findings), 'Scanner must return a JSON array');
    return { status: result.status, findings };
  }
  try {
    mkdirSync(repo);
    writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    git('init');
    git('config', 'user.name', 'Synthetic scanner test');
    git('config', 'user.email', 'scanner@example.invalid');
    writeFileSync(join(repo, 'clean.txt'), 'No credentials here.\n');
    git('add', '.');
    git('commit', '-m', 'Clean synthetic input');
    assert.equal(scan().status, 0, 'Clean history must pass with the reviewed policy');

    const files = new Map();
    for (const finding of reviewed) {
      const lines = files.get(finding.file) || [];
      while (lines.length < finding.line - 1) lines.push('// Synthetic padding');
      let payload;
      if (finding.rule === 'private-key') {
        const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
          publicKeyEncoding: { type: 'spki', format: 'pem' } });
        payload = privateKey.trimEnd().split('\n');
        secrets.push(...payload.slice(1, -1));
      } else {
        const secret = randomBytes(32).toString('hex');
        secrets.push(secret);
        // Inline suppression must NOT bypass the reviewed-fingerprint policy.
        payload = [`API_KEY="${secret}" // gitleaks:allow`];
      }
      payload.forEach((line, offset) => { lines[finding.line - 1 + offset] = line; });
      files.set(finding.file, lines);
    }
    for (const [file, lines] of files) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), `${lines.join('\n')}\n`);
    }
    git('add', '.');
    git('commit', '-m', 'Synthetic secrets at reviewed paths and lines');
    const blocked = scan();
    assert.equal(blocked.status, 1, 'New secrets in reviewed files must block');
    for (const reviewedFinding of reviewed) {
      assert.ok(blocked.findings.some(f => f.File === reviewedFinding.file &&
        f.RuleID === reviewedFinding.rule && f.StartLine === reviewedFinding.line),
      'Every reviewed location must still detect a new synthetic secret');
    }
    assert.equal(blocked.findings.length, reviewed.length, 'Expected one detection per synthetic location');

    // Prove that the exception mechanism is active, not silently ignored by the binary.
    const target = blocked.findings.find(f => f.RuleID === 'generic-api-key');
    assert.ok(target, 'A generic-key probe is required');
    writeFileSync(probeIgnore, `${ignoreText}\n${target.Fingerprint}\n`);
    const scoped = scan(probeIgnore);
    assert.equal(scoped.status, 1, 'All other synthetic findings must remain blocking');
    assert.equal(scoped.findings.length, blocked.findings.length - 1, 'Only the exact probe is ignored');
    assert.ok(!scoped.findings.some(f => f.Fingerprint === target.Fingerprint), 'Probe exception must match');
    assert.ok(scoped.findings.every(f => blocked.findings.some(original => original.Fingerprint === f.Fingerprint)),
      'No unrelated finding may be changed by an exception');

    // Same path, same line, later commit: an old exception must not hide a new secret.
    const replacement = randomBytes(32).toString('hex');
    secrets.push(replacement);
    const changed = files.get(target.File);
    changed[target.StartLine - 1] = `API_KEY="${replacement}" // gitleaks:allow`;
    writeFileSync(join(repo, target.File), `${changed.join('\n')}\n`);
    git('add', '.');
    git('commit', '-m', 'A later synthetic secret is not covered by an old exception');
    const future = scan(probeIgnore);
    assert.equal(future.status, 1, 'A later commit must block again');
    assert.equal(future.findings.length, blocked.findings.length, 'New finding must not be suppressed');
    assert.ok(future.findings.some(f => f.File === target.File && f.StartLine === target.StartLine &&
      f.RuleID === target.RuleID && f.Fingerprint !== target.Fingerprint), 'Exception must be commit-specific');
    console.log(`Pinned Gitleaks history checks passed: ${reviewed.length} locations protected, exact exceptions, later commits, redaction.`);
  } finally {
    const actual = realpathSync(scratch);
    assert.ok(dirname(actual) === tempRoot && basename(actual).startsWith('zwanga-gitleaks-history-'),
      'Refusing to clean an unexpected temporary directory');
    rmSync(actual, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try { run(process.argv[2]); }
  catch (error) {
    // Assertions never embed subprocess output, source snippets or generated keys.
    console.error(error.code === 'ERR_ASSERTION' ? error.message : 'History scanner checks failed; details withheld.');
    process.exitCode = 1;
  }
}
module.exports = { reviewedFindings };
