import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { redactJSON, type JsonValue } from '../redact.ts';
import { parseCases } from '../benchmark/cases.ts';
import { runBenchmark } from '../benchmark/run.ts';
import { loadValidCorpus, registerA02Suite } from './lib/a02.ts';
import { buildInventory, EMPTY_INVENTORY, evaluateRun, parseReport, RATIO_MEASURES } from './lib/a04.ts';

registerA02Suite({
  name: 'BenchmarkRunner',
  // Deliberately bypass the candidate's return type to test the runtime boundary.
  run: (raw, detector) => runBenchmark(parseCases(raw), (input) => detector(input) as JsonValue),
});

const mask = '[REDACTED]';
const demoField = {
  schemaVersion: 1, id: 'demo-snapshot', category: 'mixed',
  input: { nested: { accessTokenValue: 'DEMO_TOKEN' } },
  expected: { nested: { accessTokenValue: mask } },
  targets: [{ id: 'demo-token', kind: 'field', path: ['nested', 'accessTokenValue'] }],
};
const demoClean = {
  schemaVersion: 1, id: 'demo-clean', category: 'clean', input: 'DEMO_CLEAN', expected: 'DEMO_CLEAN', targets: [],
};

test('C-04 default and identity use the same cases and all six denominators', () => {
  const cases = parseCases(loadValidCorpus());
  const correct = runBenchmark(cases, redactJSON);
  const identity = runBenchmark(cases, (input) => input);
  assert.equal(correct.counts.cases, 3);
  assert.equal(correct.counts.targets, 3);
  for (const measure of RATIO_MEASURES) {
    assert.equal(identity.counts[measure].denominator, correct.counts[measure].denominator, measure);
  }
  assert.equal(identity.counts.targetCoverage.numerator, 0);
  assert.equal(identity.counts.idempotency.numerator, 3);
  assert.ok(correct.cases.every((entry) => entry.exact && entry.idempotent));
});

test('C-04 snapshots the first result before the second call and the gate rejects the regression', () => {
  const reused = structuredClone(demoField.input);
  const cases = parseCases([demoField]);
  const args: JsonValue[] = [];
  const report = runBenchmark(cases, (input) => {
    assert.notEqual(input, cases[0].input);
    assert.notEqual(input, reused);
    assert.notEqual(input, args[0]);
    assert.deepEqual(input, demoField.input);
    args.push(input);
    if (args.length === 2) reused.nested.accessTokenValue = mask;
    return reused;
  });
  assert.equal(args.length, 2);
  for (const measure of ['targetCoverage', 'exactOutput', 'idempotency'] as const) {
    assert.deepEqual(report.counts[measure], { numerator: 0, denominator: 1, ratio: 0 });
  }
  assert.deepEqual(report.cases[0].targets, [{ id: 'demo-token', covered: false }]);
  const { inventory: head, diagnostics } = buildInventory([{ path: 'demo.json', text: JSON.stringify(demoField) }], 'head');
  assert.deepEqual(diagnostics, []);
  const issues = evaluateRun({
    base: EMPTY_INVENTORY, head,
    run: { exitCode: 0, signal: null, stdout: JSON.stringify(report), stderr: '', error: null },
  });
  assert.equal(issues.length, 3);
  for (const [index, criterion] of ['target-coverage', 'exact-output', 'idempotency'].entries()) {
    assert.equal(issues[index].rule, 'A-04');
    assert.match(issues[index].message, new RegExp(`${criterion}.*demo-snapshot`));
  }
  assert.match(issues[0].message, /demo-token/);
});

test('C-04 later cases cannot change either earlier snapshot', () => {
  const first = structuredClone(demoField.expected);
  const second = structuredClone(demoField.expected);
  let invocation = 0;
  const report = runBenchmark(parseCases([demoField, demoClean]), (input) => {
    switch (++invocation) {
      case 1: return first;
      case 2:
        assert.deepEqual(input, demoField.expected);
        assert.notEqual(input, first);
        return second;
      default:
        first.nested.accessTokenValue = 'DEMO_OTHER';
        second.nested.accessTokenValue = 'DEMO_LATER';
        return input;
    }
  });
  assert.equal(invocation, 4);
  assert.equal(report.cases[0].exact, true);
  assert.equal(report.cases[0].targets[0].covered, true);
  assert.equal(report.cases[0].idempotent, true);
});

test('A-02 rejects an argument changed without changing its JSON content', () => {
  assert.throws(() => runBenchmark(parseCases([demoField]), (input) => {
    Object.freeze(input);
    return input;
  }), /A-02.*demo-snapshot.*invocation 1.*mutat/i);
});

function directFixture(t: TestContext, files: Record<string, string>, candidate?: string) {
  const root = mkdtempSync(join(tmpdir(), 'redact-run-'));
  t.after(() => rmSync(root, { recursive: true }));
  mkdirSync(join(root, 'benchmark', 'cases'), { recursive: true });
  for (const file of ['package.json', 'redact.ts', 'benchmark/cases.ts', 'benchmark/score.ts', 'benchmark/run.ts']) {
    copyFileSync(new URL(`../${file}`, import.meta.url), join(root, file));
  }
  if (candidate !== undefined) writeFileSync(join(root, 'redact.ts'), candidate);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'benchmark', 'cases', name), text);
  return (...args: string[]) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
}

test('C-04 importing the direct entry does not read a corpus or emit a report', (t) => {
  const result = directFixture(t, { 'broken.json': '{' })('--input-type=module', '-e', "import './benchmark/run.ts'");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

for (const covered of [true, false]) {
  const entry = covered ? demoField : {
    ...demoField, input: { nested: { label: 'DEMO_VALUE' } }, expected: { nested: { label: mask } },
    targets: [{ ...demoField.targets[0], path: ['nested', 'label'] }],
  };
  test(`C-04 the direct entry emits one gate-compatible report for a ${covered ? 'covered target' : 'scored miss'}`, (t) => {
    const result = directFixture(t, { 'field.json': JSON.stringify(entry) })(join('benchmark', 'run.ts'));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const { report, diagnostics } = parseReport(result.stdout);
    assert.deepEqual(diagnostics, []);
    assert.equal(report?.cases[0].id, demoField.id);
    assert.deepEqual(report?.cases[0].targets, [{ id: 'demo-token', covered }]);
    assert.equal(report?.cases[0].exact, covered);
  });
}

const invalidEntries: { name: string; files: Record<string, string>; reason: RegExp }[] = [
  { name: 'broken JSON', files: { 'first.json': JSON.stringify(demoClean), 'last.json': '{' }, reason: /last\.json.*invalid JSON/i },
  { name: 'inconsistent labels', files: { 'first.json': JSON.stringify(demoClean), 'last.json': JSON.stringify({ ...demoField, expected: demoField.input }) }, reason: /corpus\[1\].*demo-snapshot.*expected disagrees/i },
  { name: 'empty corpus', files: {}, reason: /cases.*empty/i },
];
for (const { name, files, reason } of invalidEntries) {
  test(`A-02 the direct entry rejects ${name} without a partial report`, (t) => {
    const result = directFixture(t, files, "export function redactJSON() { throw new Error('DEMO_MUST_NOT_RUN'); }")(join('benchmark', 'run.ts'));
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /A-02/);
    assert.match(result.stderr, reason);
  });
}

for (const invocation of [1, 2]) {
  test(`A-02 the direct entry rejects an invalid result on invocation ${invocation}`, (t) => {
    const candidate = `let calls = 0; export function redactJSON(input) { return ++calls === ${2 + invocation} ? undefined : input; }`;
    const result = directFixture(t, { 'first.json': JSON.stringify(demoClean), 'last.json': JSON.stringify(demoField) }, candidate)(join('benchmark', 'run.ts'));
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(`A-02.*demo-snapshot.*invocation ${invocation}.*not JSON`));
  });
}
