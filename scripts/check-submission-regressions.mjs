import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'This fixture harness runs only in GitHub Actions.');
assert.equal(process.env.FEYO_RUN_SUBMISSION_REGRESSIONS, '1', 'Explicit fixture-run opt-in is required.');

const sourcePath = 'src/lib/stellar/payment-attempt.ts';
const original = readFileSync(sourcePath, 'utf8');
const evidenceDir = resolve('.feyo-submission-evidence');
mkdirSync(evidenceDir, { recursive: true });

function run(command, args, env = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null, 'Child process was interrupted; this is not test evidence.');
  return result.status;
}

function specs(suites) {
  return suites.flatMap(suite => [...(suite.specs ?? []), ...specs(suite.suites ?? [])]);
}

function browserRun(name, args, port) {
  const file = resolve(evidenceDir, name + '.json');
  const status = run(process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', 'submission-failures.spec.mjs',
    '--project=chromium', '--workers=1', '--retries=0', '--reporter=line,json',
    '--output=' + resolve(evidenceDir, name + '-traces'), ...args,
  ], { FEYO_BROWSER_PORT: String(port), PLAYWRIGHT_JSON_OUTPUT_NAME: file });
  const report = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(report.errors ?? [], [], 'Infrastructure errors are not a caught mutation.');
  return { status, report, cases: specs(report.suites).flatMap(spec =>
    spec.tests.map(test => ({ spec, test }))) };
}

function replaceExact(source, needle, replacement, count = 1) {
  assert.equal(source.split(needle).length - 1, count, 'Mutation target changed: ' + needle);
  return source.split(needle).join(replacement);
}

const mutants = [
  {
    name: 'wallet-context-checks',
    title: 'a wallet account change blocks broadcast',
    apply: source => replaceExact(source,
      'if (!(await options.confirmWallet()))',
      'if (Boolean(0) && !(await options.confirmWallet()))', 2),
  },
  {
    name: 'durable-broadcast-marker',
    title: 'unseen failed submit retries the original envelope after reload',
    apply: source => replaceExact(source,
      'if (!writeAttempt(options.storage, marked))',
      'if (Boolean(0) && !writeAttempt(options.storage, marked))'),
  },
  {
    name: 'second-exact-hash-read',
    title: 'expired attempt clears only after a later ledger and two absent exact-hash reads',
    apply: source => replaceExact(source,
      'const finalCheck = await verifyTestnetPaymentWithTimeout(expected(attempt), { client, signal: options.signal });',
      'const finalCheck = verification;'),
  },
];

const evidence = { stress: null, mutations: [] };
try {
  const repeated = browserRun('ten-repeats', ['--repeat-each=10'], 3110);
  assert.equal(repeated.status, 0, 'The unmodified submission suite must pass all ten repetitions.');
  assert.equal(repeated.cases.length, 70, 'Seven submission cases must each execute ten times.');
  assert.equal(new Set(repeated.cases.map(item => item.spec.title)).size, 7);
  assert.equal(repeated.report.stats.expected, 70);
  assert.equal(repeated.report.stats.unexpected, 0);
  assert.equal(repeated.report.stats.flaky, 0);
  assert.equal(repeated.report.stats.skipped, 0);
  for (const item of repeated.cases) {
    assert.equal(item.test.expectedStatus, 'passed');
    assert.deepEqual(item.test.results.map(result => result.status), ['passed']);
  }
  evidence.stress = { repetitions: 10, expected: 70, passed: 70, retries: 0 };
  console.log('Unmodified submission suite: 70/70 passed, ten repetitions, no retries.');

  for (const [index, mutant] of mutants.entries()) {
    console.log('Expecting a safety assertion failure for mutant: ' + mutant.name);
    writeFileSync(sourcePath, mutant.apply(original));
    rmSync('.next', { recursive: true, force: true });
    assert.equal(run('npm', ['run', 'build']), 0, 'A mutant build failure is not test evidence.');
    const result = browserRun(mutant.name, ['--grep', mutant.title], 3111 + index);
    assert.equal(result.status, 1, 'The selected test must reject this mutation.');
    assert.equal(result.cases.length, 1);
    assert.equal(result.cases[0].spec.title, mutant.title);
    assert.equal(result.cases[0].test.expectedStatus, 'passed');
    assert.equal(result.report.stats.unexpected, 1);
    assert.equal(result.report.stats.expected, 0);
    assert.equal(result.report.stats.skipped, 0);
    assert.equal(result.report.stats.flaky, 0);
    const outcomes = result.cases[0].test.results;
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].status, 'failed', 'A timeout or interrupted test is not assertion evidence.');
    const errors = outcomes[0].errors ?? [];
    assert.ok(errors.some(error => {
      const message = stripVTControlCharacters(error.message ?? '');
      return message.includes('expect(') &&
        ((error.location?.file ?? '').includes('submission-failures.spec.mjs') ||
          (error.stack ?? '').includes('submission-failures.spec.mjs'));
    }), 'The failure must come from an assertion in the selected submission test.');
    evidence.mutations.push({ name: mutant.name, test: mutant.title, caughtByAssertion: true });
    writeFileSync(sourcePath, original);
    console.log('Caught mutant with the selected safety assertion: ' + mutant.name);
  }
  writeFileSync(resolve(evidenceDir, 'summary.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('Submission safety evidence: ' + JSON.stringify(evidence));
} finally {
  writeFileSync(sourcePath, original);
  rmSync('.next', { recursive: true, force: true });
  assert.equal(readFileSync(sourcePath, 'utf8'), original, 'Restore the unmodified payment source.');
}
