import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseCases, type Json } from '../benchmark/cases.ts';
import { scoreCases, type Observation } from '../benchmark/score.ts';

const mask = '[REDACTED]';
const fixture = (id: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/a04/corpus/${id}.json`, import.meta.url), 'utf8'));
const cases = parseCases([fixture('demo-two-spans'), {
  schemaVersion: 1, id: 'demo-field', category: 'mixed',
  input: { accessTokenValue: 'DEMO_TOKEN', tokenCount: 2 },
  expected: { accessTokenValue: mask, tokenCount: 2 },
  targets: [{ id: 'demo-token', kind: 'field', path: ['accessTokenValue'] }],
}, fixture('demo-clean')]);
const [spans, , clean] = cases;
const correct: Observation[] = cases.map((entry) => ({ case: entry, first: entry.expected, second: entry.expected }));
const ratio = (numerator: number, denominator: number) => ({
  numerator, denominator, ratio: denominator ? numerator / denominator : 'n/a',
});

test('C-03 aggregates independently labeled cases and all denominator strata without changing observations', () => {
  const before = structuredClone(correct);
  assert.deepEqual(scoreCases(correct).counts, {
    cases: 3, targets: 3, targetCoverage: ratio(3, 3), falsePositive: ratio(0, 3),
    falsePositiveClean: ratio(0, 1), falsePositivePositive: ratio(0, 2),
    exactOutput: ratio(3, 3), idempotency: ratio(3, 3),
  });
  assert.deepEqual(correct, before);
  assert.deepEqual(scoreCases([correct[2]]).counts, {
    cases: 1, targets: 0, targetCoverage: ratio(0, 0), falsePositive: ratio(0, 1),
    falsePositiveClean: ratio(0, 1), falsePositivePositive: ratio(0, 0),
    exactOutput: ratio(1, 1), idempotency: ratio(1, 1),
  });
  assert.deepEqual(scoreCases(correct.slice(0, 2)).counts.falsePositiveClean, ratio(0, 0));
});

function vary(index: number, first: Json, second: Json = first) {
  return scoreCases(correct.map((observation, i) => i === index ? { ...observation, first, second } : observation));
}

for (const replacement of ['[REDACTE]', `${mask}DEMO_REMAINDER`, 'DEMO_TWO']) {
  test(`C-03 an incomplete second span (${replacement}) misses only that target`, () => {
    const text = String(spans.expected);
    const start = text.lastIndexOf(mask);
    const report = vary(0, text.slice(0, start) + replacement + text.slice(start + mask.length));
    assert.deepEqual(report.cases[0].targets, spans.targets.map(({ id }, index) => ({ id, covered: index === 0 })));
    assert.deepEqual(report.counts.targetCoverage, ratio(2, 3));
    assert.deepEqual(report.counts.exactOutput, ratio(2, 3));
    assert.deepEqual(report.counts.falsePositive, ratio(0, 3));
    assert.deepEqual(report.counts.idempotency, ratio(3, 3));
  });
}

test('C-03 disaggregates collateral from changes in clean controls', () => {
  const cleanEdit = vary(2, mask);
  assert.deepEqual(cleanEdit.counts.falsePositive, ratio(1, 3));
  assert.deepEqual(cleanEdit.counts.falsePositiveClean, ratio(1, 1));
  assert.deepEqual(cleanEdit.counts.falsePositivePositive, ratio(0, 2));
  for (const edit of [vary(0, String(spans.expected).replace('; ', ' ')), vary(1, { accessTokenValue: mask, tokenCount: 8 })]) {
    assert.deepEqual(edit.counts.falsePositive, ratio(1, 3));
    assert.deepEqual(edit.counts.falsePositiveClean, ratio(0, 1));
    assert.deepEqual(edit.counts.falsePositivePositive, ratio(1, 2));
    assert.deepEqual(edit.counts.targetCoverage, ratio(3, 3));
  }
});

test('C-03 a second-output-only change affects only idempotency', () => {
  const report = vary(2, clean.expected, mask);
  assert.deepEqual(report.counts, { ...scoreCases(correct).counts, idempotency: ratio(2, 3) });
  assert.equal(report.cases[2].idempotent, false);
});

test('C-03 detects structural changes without conflating a wrong field value with collateral', () => {
  const [entry] = parseCases([{
    schemaVersion: 1, id: 'demo-structure', category: 'mixed',
    input: { items: [{ accessTokenValue: { label: 'DEMO_TOKEN' }, label: 'DEMO_KEEP' }] },
    expected: { items: [{ accessTokenValue: mask, label: 'DEMO_KEEP' }] },
    targets: [{ id: 'demo-field', kind: 'field', path: ['items', 0, 'accessTokenValue'] }],
  }]);
  function flags(first: Json) {
    const [result] = scoreCases([{ case: entry, first, second: first }]).cases;
    return [result.targets[0].covered, result.falsePositive];
  }
  assert.deepEqual(flags({ items: [{ label: 'DEMO_KEEP', accessTokenValue: mask }] }), [true, false]);
  assert.deepEqual(flags({ items: [{ accessTokenValue: ['DEMO_WRONG'], label: 'DEMO_KEEP' }] }), [false, false]);
  for (const result of [{}, { items: [] }, { items: { 0: null } }, { items: [{ label: 'DEMO_KEEP' }] }]) {
    assert.deepEqual(flags(result), [false, true]);
  }
  assert.deepEqual(flags({ items: [{ accessTokenValue: mask, label: null }, 'DEMO_EXTRA'] }), [true, true]);
  assert.deepEqual(flags({ items: [{ accessTokenValue: mask, label: 'DEMO_KEEP', extra: 'DEMO_EXTRA' }] }), [true, true]);
});

function align(input: string, expected: string, ranges: readonly (readonly [number, number])[], first: string) {
  const [entry] = parseCases([{
    schemaVersion: 1, id: 'demo-alignment', category: 'mixed', input, expected,
    targets: ranges.map(([start, end], index) => ({ id: `demo-span-${index}`, kind: 'span', path: [], start, end })),
  }]);
  const [result] = scoreCases([{ case: entry, first, second: first }]).cases;
  return [result.targets.map((target) => target.covered), result.falsePositive];
}

test('C-03 match wins a tie; edits to adjacent marker boundaries belong to the left marker', () => {
  assert.deepEqual(align('DEMO_A]', `${mask}]`, [[0, 6]], mask), [[true], true]);
  assert.deepEqual(align('DEMO_ADEMO_B', mask.repeat(2), [[6, 12], [0, 6]], `${mask}!${mask}`), [[true, false], false]);
  assert.deepEqual(align('DEMO_A', mask, [[0, 6]], `!${mask}`), [[false], false]);
});

test('C-03 substitutions win over deletions and insertions; deletions win over insertions', () => {
  assert.deepEqual(align('DEMO_A]', `${mask}]`, [[0, 6]], '[REDACD]]]'), [[false], false]);
  assert.deepEqual(align('DEMO_A!', `${mask}!`, [[0, 6]], `${mask}\u{1f600}`), [[true], true]);
  assert.deepEqual(align('!DEMO_A]', `!${mask}]`, [[1, 7]], '![RDEDA!]'), [[false], false]);
});

test('C-03 aligns UTF-16 code units, not Unicode code points', () => {
  const face = '\u{1f600}';
  assert.deepEqual(align(`DEMO_A${face}`, `${mask}${face}`, [[0, 6]], `${mask}\ud83d${face}\ude00`), [[true], true]);
});

test('C-03 rejects empty and duplicate observations', () => {
  assert.throws(() => scoreCases([]), /empty/i);
  assert.throws(() => scoreCases([correct[0], correct[0]]), /duplicate.*demo-two-spans/i);
});
