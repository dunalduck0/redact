import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDouble } from './fixtures/a02/double.ts';
import { a02Checks, registerA02Suite, type A02Check } from './lib/a02.ts';
import {
  buildInventory, EMPTY_INVENTORY, evaluateRun, expectedCounts, type CorpusFile, type GateReport, type Inventory, type ReportCase, type RunResult,
} from './lib/a04.ts';
import { formatDiagnostic } from './lib/diagnostic.ts';
import { checkWorkflow, parseTapSummary, planSuites, readBaseCorpus, supportedRuntime, WORKFLOW_PATH } from './lib/gate.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

// ---------------------------------------------------------------- A-02

registerA02Suite(createDouble());

describe('A-02 shared suite detects defective boundaries (harness evidence)', () => {
  const checks = a02Checks();
  const byName = (pattern: RegExp): A02Check[] => {
    const found = checks.filter((check) => pattern.test(check.name));
    assert.ok(found.length > 0, `no A-02 check matches ${pattern}`);
    return found;
  };
  const defects: [string, Parameters<typeof createDouble>[0], RegExp][] = [
    ['runs the detector before validating the entire corpus', { validateBeforeRunning: false }, /invalid corpus '(inconsistent-label|unlabelled-clean-change|field-with-offsets|unsupported-version|overlapping-spans|duplicate-case-id|missing-id)'/],
    ['accepts observable mutation', { checkMutation: false }, /observable mutation/],
    ['passes non-JSON results to scoring', { validateOutputs: false }, /non-JSON result/],
    ['omits case and invocation from errors', { contextualErrors: false }, /detector exception|observable mutation|non-JSON/],
  ];
  for (const [defect, options, pattern] of defects) {
    test(`a double that ${defect} fails every matching A-02 check`, () => {
      const subject = createDouble(options);
      for (const check of byName(pattern)) {
        assert.throws(() => check.run(subject), assert.AssertionError, `check '${check.name}' did not detect: ${defect}`);
      }
    });
  }
});

// ---------------------------------------------------------------- A-04 evaluation

const CORPUS_DIR = join(FIXTURES, 'a04', 'corpus');
const CORPUS_FILES: CorpusFile[] = readdirSync(CORPUS_DIR).sort().map((name) => ({
  path: `benchmark/cases/${name}`, text: readFileSync(join(CORPUS_DIR, name), 'utf8'),
}));
const CORRECT = readFileSync(join(FIXTURES, 'a04', 'report-correct.json'), 'utf8');

function inventory(files: readonly CorpusFile[]): Inventory {
  const built = buildInventory(files, 'head');
  assert.deepEqual(built.diagnostics, []);
  return built.inventory;
}

const HEAD = inventory(CORPUS_FILES);

function ok(stdout: string): RunResult {
  return { exitCode: 0, signal: null, stdout, stderr: '', error: null };
}

/** Rewrites per-case results and recomputes counts so totals stay self-consistent. */
function variant(edit: (cases: ReportCase[]) => ReportCase[]): string {
  const report = JSON.parse(CORRECT) as GateReport;
  const cases = edit(structuredClone(report.cases) as ReportCase[]);
  return JSON.stringify({ ...report, counts: expectedCounts(cases), cases });
}

function patchCase(id: string, patch: Partial<ReportCase>): (cases: ReportCase[]) => ReportCase[] {
  return (cases) => cases.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry));
}

function evaluate(stdout: string, options: { base?: Inventory; head?: Inventory; run?: Partial<RunResult> } = {}): string[] {
  return evaluateRun({ base: options.base ?? HEAD, head: options.head ?? HEAD, run: { ...ok(stdout), ...options.run } }).map(formatDiagnostic);
}

function assertRejected(lines: readonly string[], ...fragments: string[]): void {
  assert.ok(lines.length > 0, 'expected the gate evaluation to reject');
  for (const line of lines) assert.match(line, /^A-04 .+ Remediation: /);
  const joined = lines.join('\n');
  for (const fragment of fragments) assert.ok(joined.includes(fragment), `expected "${fragment}" in:\n${joined}`);
}

function withoutTarget(file: string, targetId: string): CorpusFile[] {
  return CORPUS_FILES.map((entry) => {
    if (!entry.path.endsWith(file)) return entry;
    const value = JSON.parse(entry.text) as { targets: { id: string }[] };
    return { ...entry, text: JSON.stringify({ ...value, targets: value.targets.filter((target) => target.id !== targetId) }) };
  });
}

describe('A-04 gate evaluation', () => {
  test('accepts a complete, correct report', () => {
    assert.deepEqual(evaluate(CORRECT), []);
  });

  test('accepts reordered cases and additional report members', () => {
    assert.deepEqual(evaluate(variant((cases) => [...cases].reverse().map((entry) => ({ ...entry, note: 'DEMO_EXTRA' })))), []);
  });

  test('accepts a base without a corpus (empty inventory)', () => {
    assert.deepEqual(evaluate(CORRECT, { base: EMPTY_INVENTORY }), []);
  });

  test('rejects one missed target in an otherwise correct corpus', () => {
    const report = variant((cases) => cases.map((entry) => entry.id === 'demo-two-spans'
      ? { ...entry, exact: false, targets: entry.targets.map((target) => (target.id === 'access-token-2' ? { ...target, covered: false } : target)) }
      : entry));
    assertRejected(evaluate(report), 'criterion target-coverage', "case 'demo-two-spans'", "'access-token-2'");
  });

  test('rejects a collateral edit in a positive case', () => {
    assertRejected(evaluate(variant(patchCase('demo-fields', { falsePositive: true, exact: false }))), 'criterion false-positive', "case 'demo-fields' has an unintended (collateral) change");
  });

  test('rejects a changed clean control', () => {
    assertRejected(evaluate(variant(patchCase('demo-clean', { falsePositive: true, exact: false }))), "clean control 'demo-clean' was changed");
  });

  test('rejects inexact output', () => {
    assertRejected(evaluate(variant(patchCase('demo-fields', { exact: false }))), 'criterion exact-output', "'demo-fields'");
  });

  test('rejects non-idempotent output', () => {
    assertRejected(evaluate(variant(patchCase('demo-two-spans', { idempotent: false }))), 'criterion idempotency', "'demo-two-spans'");
  });

  test('rejects the C-04 snapshot-regression outcome (uncovered, inexact, non-idempotent)', () => {
    const report = variant((cases) => cases.map((entry) => entry.id === 'demo-fields'
      ? { ...entry, exact: false, idempotent: false, targets: entry.targets.map((target) => ({ ...target, covered: target.id !== 'access-token-value' })) }
      : entry));
    assertRejected(evaluate(report), 'target-coverage', "'access-token-value'", 'exact-output', 'idempotency');
  });

  test('rejects a skipped case', () => {
    assertRejected(evaluate(variant((cases) => cases.filter((entry) => entry.id !== 'demo-clean'))), "case 'demo-clean' is missing from the report (skipped)");
  });

  test('rejects a duplicated case', () => {
    assertRejected(evaluate(variant((cases) => [...cases, cases[0] as ReportCase])), "case 'demo-clean' is reported more than once");
  });

  test('rejects a skipped case even when totals stay constant', () => {
    const report = variant((cases) => cases.map((entry) => (entry.id === 'demo-clean' ? { ...entry, id: 'demo-impostor' } : entry)));
    assertRejected(evaluate(report), "case 'demo-clean' is missing from the report", "case 'demo-impostor' is not in the head corpus");
  });

  test('rejects a skipped target', () => {
    const report = variant((cases) => cases.map((entry) => (entry.id === 'demo-two-spans' ? { ...entry, targets: entry.targets.slice(0, 1) } : entry)));
    assertRejected(evaluate(report), "target(s) 'access-token-2' missing from the report (skipped)");
  });

  test('rejects a duplicated target even when totals stay constant', () => {
    const report = variant((cases) => cases.map((entry) => (entry.id === 'demo-two-spans' ? { ...entry, targets: [entry.targets[0], entry.targets[0]] as ReportCase['targets'] } : entry)));
    assertRejected(evaluate(report), "target(s) 'access-token-1' reported more than once", "'access-token-2' missing");
  });

  test('rejects a case removed at head, even if the report matches head', () => {
    const head = inventory(CORPUS_FILES.filter((file) => !file.path.endsWith('demo-fields.json')));
    const report = variant((cases) => cases.filter((entry) => entry.id !== 'demo-fields'));
    assertRejected(evaluate(report, { head }), "case 'demo-fields' exists at base", 'removed at head');
  });

  test('rejects a target removed at head, even if the report matches head', () => {
    const head = inventory(withoutTarget('demo-two-spans.json', 'access-token-2'));
    const report = variant((cases) => cases.map((entry) => (entry.id === 'demo-two-spans' ? { ...entry, targets: entry.targets.slice(0, 1) } : entry)));
    assertRejected(evaluate(report, { head }), "target(s) 'access-token-2' of case 'demo-two-spans' were removed at head");
  });

  test('rejects an empty head corpus', () => {
    assertRejected(evaluate(CORRECT, { head: EMPTY_INVENTORY, base: EMPTY_INVENTORY }), 'empty corpus');
  });

  test('rejects runner errors without reading a partial report', () => {
    assertRejected(evaluate(CORRECT, { run: { exitCode: 1 } }), 'runner error: exited with code 1');
    assertRejected(evaluate(CORRECT, { run: { exitCode: null, signal: 'SIGTERM' } }), 'signal SIGTERM');
    assertRejected(evaluate('', { run: { exitCode: null, error: 'spawnSync node ETIMEDOUT' } }), 'ETIMEDOUT');
  });

  test('rejects a missing report', () => {
    assertRejected(evaluate(''), 'missing report');
  });

  test('rejects malformed reports', () => {
    assertRejected(evaluate('DEMO not json'), 'malformed report');
    assertRejected(evaluate(`${CORRECT}\n${CORRECT}`), 'exactly one JSON document');
    assertRejected(evaluate(JSON.stringify({ ...JSON.parse(CORRECT), reportVersion: 2 })), 'reportVersion');
    assertRejected(evaluate(JSON.stringify({ ...JSON.parse(CORRECT), cases: 'DEMO' })), 'cases: must be an array');
    assertRejected(evaluate(JSON.stringify({ ...JSON.parse(CORRECT), counts: { ...JSON.parse(CORRECT).counts, exactOutput: { numerator: 3, denominator: 2 } } })), 'counts.exactOutput');
    const inconsistent = JSON.parse(CORRECT) as { cases: ReportCase[] };
    (inconsistent.cases[0] as { exact: boolean }).exact = false;
    assertRejected(evaluate(JSON.stringify(inconsistent)), 'counts disagree with per-case results (exactOutput)');
  });

  test('reports invalid corpus files', () => {
    const lines = (files: CorpusFile[]): string[] => buildInventory(files, 'head').diagnostics.map(formatDiagnostic);
    assertRejected(lines([{ path: 'benchmark/cases/a.json', text: '{ DEMO' }]), 'not valid JSON');
    assertRejected(lines([{ path: 'benchmark/cases/a.json', text: '{"category":"clean","targets":[]}' }]), 'lacks a string id');
    assertRejected(lines([CORPUS_FILES[0] as CorpusFile, { ...(CORPUS_FILES[0] as CorpusFile), path: 'benchmark/cases/copy.json' }]), 'duplicate case id');
    assertRejected(lines([{ path: 'benchmark/cases/a.json', text: '{"id":"x","category":"mixed","targets":[{"id":"t"},{"id":"t"}]}' }]), 'duplicate target id');
  });

  test('rejects unresolvable base revisions', () => {
    for (const revision of ['DEMO_NO_SUCH_REVISION', '--output=DEMO', '0000000000000000000000000000000000000000']) {
      const result = readBaseCorpus(ROOT, revision);
      assert.equal(result.files, null);
      assertRejected(result.diagnostics.map(formatDiagnostic), 'unresolvable base');
    }
  });
});

// ---------------------------------------------------------------- gate registry and definition

describe('gate suite registry', () => {
  const plan = (present: string[], tests: string[] = [], sources: Record<string, string> = {}) =>
    planSuites((path) => present.includes(path) || tests.includes(path), tests, (path) => sources[path] ?? '');
  const harness = ['checks/architecture.test.ts', 'checks/boundaries.test.ts'];

  test('M-01 state registers harness suites and leaves live suites pending', () => {
    const result = plan([], harness);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.run, harness);
    assert.equal(result.pending.length, 4);
  });

  test('a live suite is registered automatically when its file arrives', () => {
    const result = plan(['redact.ts'], [...harness, 'checks/redactor.test.ts']);
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.run.includes('checks/redactor.test.ts'));
  });

  test('a delivered component without its live suite fails closed', () => {
    const result = plan(['redact.ts', 'benchmark/cases.ts'], harness);
    assert.deepEqual(result.diagnostics.map((diagnostic) => diagnostic.rule), ['C-01', 'C-02']);
  });

  test('final integration requires every live suite', () => {
    const result = plan(['benchmark/run.ts'], harness);
    assert.deepEqual(result.diagnostics.map((diagnostic) => diagnostic.rule), ['C-01', 'C-02', 'C-03', 'C-04']);
    assert.ok(result.diagnostics.every((diagnostic) => diagnostic.message.includes('final integration')));
  });

  test('the live runner suite must reuse the shared A-02 suite', () => {
    const tests = [...harness, 'checks/run.test.ts'];
    assert.deepEqual(plan([], tests, { 'checks/run.test.ts': "import { test } from 'node:test';\n" }).diagnostics.map((diagnostic) => diagnostic.rule), ['A-02']);
    assert.deepEqual(plan([], tests, { 'checks/run.test.ts': "// import { registerA02Suite } from './lib/a02.ts';\n" }).diagnostics.map((diagnostic) => diagnostic.rule), ['A-02']);
    assert.deepEqual(plan([], tests, { 'checks/run.test.ts': "import { registerA02Suite } from './lib/a02.ts';\n" }).diagnostics, []);
  });

  test('a missing harness suite fails closed', () => {
    assert.deepEqual(plan([], ['checks/architecture.test.ts']).diagnostics.map((diagnostic) => diagnostic.location), ['checks/boundaries.test.ts']);
  });

  test('suite results require a TAP summary with tests and no failures, skips, or todos', () => {
    assert.deepEqual(parseTapSummary('# tests 3\n# suites 1\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'), { tests: 3, pass: 3, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
    assert.equal(parseTapSummary('ok 1 - DEMO\n'), null);
  });

  test('runtime support matches Node.js 22.18+ (22.x) or 24+', () => {
    assert.deepEqual(['v22.17.1', 'v22.18.0', 'v23.11.0', 'v24.0.0', 'v26.1.0'].map(supportedRuntime), [false, true, false, true, true]);
  });
});

describe('required PR gate definition', () => {
  const live = readFileSync(join(ROOT, WORKFLOW_PATH), 'utf8').replaceAll('\r\n', '\n');

  test('the checked-in workflow runs the gate on every pull request without filters or opt-outs', () => {
    assert.deepEqual(checkWorkflow(live), []);
  });

  test('missing workflow, filters, conditions, and opt-outs are rejected', () => {
    assert.equal(checkWorkflow(null)[0]?.rule, 'A-04');
    const variants: [string, string][] = [
      ['path filter', live.replace('  pull_request:\n', '  pull_request:\n    paths:\n      - "redact.ts"\n')],
      ['paths-ignore', live.replace('  pull_request:\n', '  pull_request:\n    paths-ignore:\n      - "docs/**"\n')],
      ['branch filter', live.replace('  pull_request:\n', '  pull_request:\n    branches: [main]\n')],
      ['job condition', live.replace('    runs-on:', "    if: github.actor != 'DEMO'\n    runs-on:")],
      ['continue-on-error', live.replace('      - name: Required PR gate\n', '      - name: Required PR gate\n        continue-on-error: true\n')],
      ['different command', live.replace('node checks/gate.ts --base', 'node checks/architecture.ts --base')],
      ['shallow checkout', live.replace('fetch-depth: 0', 'fetch-depth: 1')],
    ];
    for (const [name, text] of variants) {
      assert.notEqual(text, live, `${name} variant did not change the workflow`);
      assert.ok(checkWorkflow(text.replaceAll('\r\n', '\n')).length > 0, `${name} was accepted`);
    }
  });
});

// ---------------------------------------------------------------- gate end to end

const STUB_SUITE = "import { test } from 'node:test';\ntest('DEMO stub suite', () => {});\n";
const STUB_RUN_SUITE = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { registerA02Suite } from './lib/a02.ts';\ntest('DEMO stub suite', () => assert.equal(typeof registerA02Suite, 'function'));\n";
const FAILING_SUITE = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('DEMO failing suite', () => assert.fail('DEMO_FAILURE'));\n";
const SKIPPING_SUITE = "import { test } from 'node:test';\ntest('DEMO skipped', { skip: true }, () => {});\ntest('DEMO ok', () => {});\n";
const LIVE_SUITE_FILES: Record<string, string> = {
  'checks/redactor.test.ts': STUB_SUITE,
  'checks/cases.test.ts': STUB_SUITE,
  'checks/score.test.ts': STUB_SUITE,
  'checks/run.test.ts': STUB_RUN_SUITE,
};
const temporaryRoots: string[] = [];
after(() => {
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): string {
  const result = spawnSync('git', ['-C', root, '-c', 'user.name=DEMO_USER', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A temporary git repository holding the valid fixture tree, the live gate library and workflow, and stub suites. */
function fixtureRepository(): { root: string; withoutCorpus: string; complete: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'redact-gate-')));
  temporaryRoots.push(root);
  cpSync(join(FIXTURES, 'architecture', 'valid'), root, { recursive: true });
  cpSync(join(ROOT, 'checks', 'lib'), join(root, 'checks', 'lib'), { recursive: true });
  writeTree(root, {
    [WORKFLOW_PATH]: readFileSync(join(ROOT, WORKFLOW_PATH), 'utf8'),
    'checks/architecture.test.ts': STUB_SUITE,
    'checks/boundaries.test.ts': STUB_SUITE,
    ...LIVE_SUITE_FILES,
  });
  git(root, 'init', '-q');
  const corpus = join(root, 'benchmark', 'cases');
  const saved = readdirSync(corpus).map((name) => [name, readFileSync(join(corpus, name), 'utf8')] as const);
  rmSync(corpus, { recursive: true });
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'DEMO base without corpus');
  const withoutCorpus = git(root, 'rev-parse', 'HEAD');
  mkdirSync(corpus);
  for (const [name, text] of saved) writeFileSync(join(corpus, name), text);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'DEMO complete');
  return { root, withoutCorpus, complete: git(root, 'rev-parse', 'HEAD') };
}

function runGate(root: string, args: string[], env: Record<string, string> = {}): { status: number | null; output: string } {
  const childEnv: Record<string, string | undefined> = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  if (!('GITHUB_ACTIONS' in env)) delete childEnv.GITHUB_ACTIONS;
  const result = spawnSync(process.execPath, [join(ROOT, 'checks', 'gate.ts'), '--root', root, ...args], { cwd: root, encoding: 'utf8', env: childEnv });
  return { status: result.status, output: result.stdout + result.stderr };
}

function stageLines(output: string): Record<string, string> {
  const stages: Record<string, string> = {};
  for (const match of output.matchAll(/^\[(PASS|FAIL)\] (.+?)(?: — .*)?$/gm)) stages[match[2] as string] = match[1] as string;
  return stages;
}

describe('gate end to end (temporary fixture repositories)', () => {
  test('a complete, correct fixture run passes in automated PR mode against a base without a corpus', () => {
    const repo = fixtureRepository();
    const result = runGate(repo.root, ['--base', repo.withoutCorpus], { GITHUB_ACTIONS: 'true' });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /^gate: PASS$/m);
    assert.ok(Object.values(stageLines(result.output)).every((status) => status === 'PASS'), result.output);
  });

  test('a failing registered suite makes the gate fail', () => {
    const repo = fixtureRepository();
    writeTree(repo.root, { 'checks/score.test.ts': FAILING_SUITE });
    const result = runGate(repo.root, ['--base', repo.complete]);
    assert.equal(result.status, 1, result.output);
    const stages = stageLines(result.output);
    assert.equal(stages['suite checks/score.test.ts'], 'FAIL', result.output);
    assert.equal(stages.benchmark, 'PASS', result.output);
    assert.match(result.output, /^gate: FAIL \(1 stage failed: suite checks\/score\.test\.ts\)$/m);
  });

  test('a skipped test makes the gate fail', () => {
    const repo = fixtureRepository();
    writeTree(repo.root, { 'checks/cases.test.ts': SKIPPING_SUITE });
    const result = runGate(repo.root, ['--base', repo.complete]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /C-02 checks\/cases\.test\.ts: suite failed: 1 skipped/);
  });

  test('an unregistered extra suite is registered automatically and its failure propagates', () => {
    const repo = fixtureRepository();
    writeTree(repo.root, { 'checks/extra.test.ts': FAILING_SUITE });
    const result = runGate(repo.root, ['--base', repo.complete]);
    assert.equal(result.status, 1, result.output);
    assert.equal(stageLines(result.output)['suite checks/extra.test.ts'], 'FAIL', result.output);
  });

  test('final integration fails closed when a live suite is missing', () => {
    const repo = fixtureRepository();
    rmSync(join(repo.root, 'checks', 'score.test.ts'));
    const result = runGate(repo.root, ['--base', repo.complete]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /C-03 checks\/score\.test\.ts: live suite is required at final integration/);
  });

  test('an architecture violation makes the gate fail', () => {
    const repo = fixtureRepository();
    writeTree(repo.root, { 'benchmark/helpers.ts': 'export const DEMO_HELPER = 1;\n' });
    const result = runGate(repo.root, ['--base', repo.complete]);
    assert.equal(result.status, 1, result.output);
    assert.equal(stageLines(result.output).architecture, 'FAIL');
    assert.match(result.output, /A-01 benchmark\/helpers\.ts: unexpected path/);
  });

  test('a removed case fails against a base that has it', () => {
    const repo = fixtureRepository();
    rmSync(join(repo.root, 'benchmark', 'cases', 'fixture-clean.json'));
    const result = runGate(repo.root, ['--base', repo.complete]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /A-04 case 'fixture-clean': criterion retention/);
  });

  test('a regression in the runner output fails the benchmark stage', () => {
    const repo = fixtureRepository();
    const path = join(repo.root, 'benchmark', 'cases', 'fixture-field.json');
    const original = readFileSync(path, 'utf8');
    const changed = original.replace('"expected": { "accessTokenValue": "[REDACTED]", "tokenCount": 2 }', '"expected": { "accessTokenValue": "[REDACTED]", "tokenCount": 3 }');
    assert.notEqual(changed, original);
    writeFileSync(path, changed);
    const result = runGate(repo.root, ['--base', repo.complete]);
    assert.equal(result.status, 1, result.output);
    assert.equal(stageLines(result.output).benchmark, 'FAIL', result.output);
    assert.match(result.output, /A-04 report case 'fixture-field': criterion exact-output/);
  });

  test('the M-01 bootstrap state fails only the benchmark stage, naming the missing runner and corpus', () => {
    const repo = fixtureRepository();
    for (const path of ['redact.ts', 'benchmark', ...Object.keys(LIVE_SUITE_FILES)]) rmSync(join(repo.root, path), { recursive: true });
    const result = runGate(repo.root, ['--base', repo.withoutCorpus], { GITHUB_ACTIONS: 'true' });
    assert.equal(result.status, 1, result.output);
    const stages = stageLines(result.output);
    assert.equal(stages.benchmark, 'FAIL', result.output);
    assert.ok(Object.entries(stages).every(([name, status]) => name === 'benchmark' || status === 'PASS'), result.output);
    assert.match(result.output, /A-04 benchmark\/run\.ts, benchmark\/cases\/: required full benchmark cannot run: missing runner benchmark\/run\.ts .* and corpus/);
  });

  test('automated PR mode without a base, or with an unresolvable base, fails', () => {
    const repo = fixtureRepository();
    const missing = runGate(repo.root, [], { GITHUB_ACTIONS: 'true' });
    assert.equal(missing.status, 1, missing.output);
    assert.match(missing.output, /A-04 base: unresolvable base: automated PR mode requires the PR base revision/);
    const unresolvable = runGate(repo.root, ['--base', '0000000000000000000000000000000000000000'], { GITHUB_ACTIONS: 'true' });
    assert.equal(unresolvable.status, 1, unresolvable.output);
    assert.match(unresolvable.output, /does not resolve to a commit/);
  });

  test('a broken workflow definition fails the gate', () => {
    const repo = fixtureRepository();
    writeTree(repo.root, { [WORKFLOW_PATH]: readFileSync(join(repo.root, WORKFLOW_PATH), 'utf8').replaceAll('\r\n', '\n').replace('  pull_request:\n', '  pull_request:\n    paths:\n      - "redact.ts"\n') });
    const result = runGate(repo.root, ['--base', repo.complete]);
    assert.equal(result.status, 1, result.output);
    assert.equal(stageLines(result.output)['pr-gate-definition'], 'FAIL', result.output);
  });
});
