import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { deepCopy, stableStringify } from './json.ts';

/**
 * Reusable A-02 boundary suite. M-01 runs it against a harness double
 * (checks/boundaries.test.ts); M-03 must run it unchanged against
 * BenchmarkRunner (checks/run.test.ts), e.g.
 *   registerA02Suite({ name: 'BenchmarkRunner', run: (raw, detector) => runBenchmark(parseCases(raw), detector) });
 *
 * A subject validates the complete decoded corpus, then runs the detector twice
 * per case, returning a report or throwing. Errors for detector failures must
 * name the case ID and the invocation (`invocation 1`/`invocation 2` or `first`/`second`).
 */
export type A02Detector = (input: unknown) => unknown;

export interface A02Subject {
  readonly name: string;
  run(raw: unknown, detector: A02Detector): unknown;
}

export interface A02Check {
  readonly name: string;
  run(subject: A02Subject): void;
}

const FIXTURES = new URL('../fixtures/a02/', import.meta.url);
/** The case every misbehaving detector targets; it is last, so earlier cases have already been observed. */
export const VICTIM_CASE = 'a02-clean';

interface FixtureCase {
  readonly id: string;
  readonly input: unknown;
  readonly expected: unknown;
}

export function loadValidCorpus(): FixtureCase[] {
  return JSON.parse(readFileSync(new URL('valid-corpus.json', FIXTURES), 'utf8')) as FixtureCase[];
}

export function loadInvalidCorpora(): { name: string; raw: unknown }[] {
  const directory = new URL('invalid/', FIXTURES);
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ name: name.replace(/\.json$/, ''), raw: JSON.parse(readFileSync(new URL(name, directory), 'utf8')) as unknown }));
}

/** Correct detector: maps each case input (and expected output) to the expected output. */
function oracle(corpus: readonly FixtureCase[]): A02Detector {
  const answers = new Map<string, unknown>();
  for (const entry of corpus) {
    answers.set(stableStringify(entry.input), entry.expected);
    answers.set(stableStringify(entry.expected), entry.expected);
  }
  return (input) => {
    const key = stableStringify(input);
    assert.ok(answers.has(key), 'A-02 fixture detector received an input that is not a fixture case or its expected output');
    return deepCopy(answers.get(key));
  };
}

interface Counting {
  readonly detector: A02Detector;
  calls(): number;
}

/** Wraps the oracle; on the victim case's `invocation`-th call, `misbehave` replaces the result. */
function victimDetector(invocation: 1 | 2, misbehave: (input: unknown, correct: unknown) => unknown): Counting {
  const corpus = loadValidCorpus();
  const correct = oracle(corpus);
  const victim = corpus.find((entry) => entry.id === VICTIM_CASE) as FixtureCase;
  const victimKeys = new Set([stableStringify(victim.input), stableStringify(victim.expected)]);
  let calls = 0;
  let victimCalls = 0;
  return {
    detector: (input) => {
      calls += 1;
      const isVictim = victimKeys.has(stableStringify(input));
      const answer = correct(input);
      if (!isVictim) return answer;
      victimCalls += 1;
      return victimCalls === invocation ? misbehave(input, answer) : answer;
    },
    calls: () => calls,
  };
}

function cyclic(): unknown {
  const node: Record<string, unknown> = { label: 'DEMO_CYCLE' };
  node.self = node;
  return node;
}

function sparse(): unknown {
  const array: unknown[] = ['DEMO_A'];
  array[2] = 'DEMO_C';
  return array;
}

function accessor(): unknown {
  return Object.defineProperty({}, 'label', { enumerable: true, get: () => 'DEMO_GETTER' });
}

class DemoInstance {
  readonly label = 'DEMO_INSTANCE';
}

/** Non-JSON detector results; each must be rejected before scoring. */
export const NON_JSON_RESULTS: readonly { readonly name: string; readonly make: () => unknown }[] = [
  { name: 'undefined', make: () => undefined },
  { name: 'NaN', make: () => Number.NaN },
  { name: 'Infinity', make: () => Number.POSITIVE_INFINITY },
  { name: 'function', make: () => () => 'DEMO_FN' },
  { name: 'bigint', make: () => 1n },
  { name: 'symbol', make: () => Symbol('DEMO_SYMBOL') },
  { name: 'Date instance', make: () => new Date(0) },
  { name: 'class instance', make: () => new DemoInstance() },
  { name: 'Map', make: () => new Map([['label', 'DEMO_MAP']]) },
  { name: 'cyclic object', make: cyclic },
  { name: 'sparse array', make: sparse },
  { name: 'accessor property', make: accessor },
  { name: 'nested undefined', make: () => ({ label: 'DEMO_LABEL', items: [undefined] }) },
];

/** Observable mutations of the detector argument. */
const MUTATIONS: readonly { readonly name: string; readonly apply: (input: unknown) => void }[] = [
  { name: 'nested array push', apply: (input) => { ((input as { items: unknown[] }).items).push('DEMO_EXTRA'); } },
  { name: 'added property', apply: (input) => { (input as Record<string, unknown>).added = 'DEMO_ADDED'; } },
  { name: 'changed value', apply: (input) => { (input as Record<string, unknown>).label = 'DEMO_CHANGED'; } },
];

const INVOCATION_WORDS = { 1: /invocation\s*#?\s*1\b|\bfirst\b/i, 2: /invocation\s*#?\s*2\b|\bsecond\b/i } as const;

function expectContextualRejection(subject: A02Subject, detector: Counting, invocation: 1 | 2, what: string): void {
  let report: unknown;
  let failure: unknown;
  try {
    report = subject.run(loadValidCorpus(), detector.detector);
  } catch (error) {
    failure = error;
  }
  assert.equal(report, undefined, `A-02 ${subject.name}: ${what} on invocation ${invocation} produced a (partial) report`);
  assert.ok(failure instanceof Error, `A-02 ${subject.name}: ${what} on invocation ${invocation} was not rejected with an Error`);
  const message = String(failure.message);
  assert.ok(message.includes(VICTIM_CASE), `A-02 ${subject.name}: rejection of ${what} must name case '${VICTIM_CASE}': ${message}`);
  assert.match(message, INVOCATION_WORDS[invocation], `A-02 ${subject.name}: rejection of ${what} must name invocation ${invocation}: ${message}`);
}

export function a02Checks(): A02Check[] {
  const checks: A02Check[] = [
    {
      name: 'valid corpus reaches the detector and yields one report',
      run: (subject) => {
        const corpus = loadValidCorpus();
        let calls = 0;
        const correct = oracle(corpus);
        const report = subject.run(corpus, (input) => {
          calls += 1;
          return correct(input);
        });
        assert.notEqual(report, undefined, `A-02 ${subject.name}: valid corpus produced no report`);
        assert.equal(calls, corpus.length * 2, `A-02 ${subject.name}: expected two detector invocations per case`);
      },
    },
  ];
  for (const invalid of loadInvalidCorpora()) {
    checks.push({
      name: `invalid corpus '${invalid.name}' never reaches the detector`,
      run: (subject) => {
        let calls = 0;
        let report: unknown;
        assert.throws(() => {
          report = subject.run(invalid.raw, () => {
            calls += 1;
            return null;
          });
        }, Error, `A-02 ${subject.name}: invalid corpus '${invalid.name}' was accepted`);
        assert.equal(report, undefined);
        assert.equal(calls, 0, `A-02 ${subject.name}: detector ran before the entire corpus '${invalid.name}' was validated`);
      },
    });
  }
  for (const invocation of [1, 2] as const) {
    for (const result of NON_JSON_RESULTS) {
      checks.push({
        name: `non-JSON result (${result.name}) on invocation ${invocation} never reaches scoring`,
        run: (subject) => expectContextualRejection(subject, victimDetector(invocation, () => result.make()), invocation, `non-JSON result (${result.name})`),
      });
    }
    checks.push({
      name: `detector exception on invocation ${invocation} is surfaced with case and invocation`,
      run: (subject) => expectContextualRejection(subject, victimDetector(invocation, () => {
        throw new Error('DEMO_DETECTOR_FAILURE');
      }), invocation, 'detector exception'),
    });
    for (const mutation of MUTATIONS) {
      checks.push({
        name: `observable mutation (${mutation.name}) on invocation ${invocation} is rejected`,
        run: (subject) => expectContextualRejection(subject, victimDetector(invocation, (input, correct) => {
          mutation.apply(input);
          return correct;
        }), invocation, `observable mutation (${mutation.name})`),
      });
    }
  }
  return checks;
}

/** Registers the A-02 boundary suite for a subject with node:test. */
export function registerA02Suite(subject: A02Subject): void {
  describe(`A-02 boundary: ${subject.name}`, () => {
    for (const check of a02Checks()) test(check.name, () => check.run(subject));
  });
}
