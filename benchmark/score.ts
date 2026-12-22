import type { Case, Json, PathSegment, Target } from './cases.ts';

export interface Observation {
  readonly case: Case;
  readonly first: Json;
  readonly second: Json;
}

interface Ratio {
  readonly numerator: number;
  readonly denominator: number;
  readonly ratio: number | 'n/a';
}

interface CaseResult {
  readonly id: string;
  readonly category: Case['category'];
  readonly targets: readonly { readonly id: string; readonly covered: boolean }[];
  readonly falsePositive: boolean;
  readonly exact: boolean;
  readonly idempotent: boolean;
}

export interface Report {
  readonly reportVersion: 1;
  readonly counts: {
    readonly cases: number;
    readonly targets: number;
    readonly targetCoverage: Ratio;
    readonly falsePositive: Ratio;
    readonly falsePositiveClean: Ratio;
    readonly falsePositivePositive: Ratio;
    readonly exactOutput: Ratio;
    readonly idempotency: Ratio;
  };
  readonly cases: readonly CaseResult[];
}

type Span = Extract<Target, { kind: 'span' }>;
const MASK = '[REDACTED]';

function isArray(value: Json): value is readonly Json[] {
  return Array.isArray(value);
}

function isObject(value: Json): value is { readonly [key: string]: Json } {
  return value !== null && typeof value === 'object' && !isArray(value);
}

function equal(left: Json, right: Json): boolean {
  if (left === right) return true;
  if (isArray(left) && isArray(right)) {
    return left.length === right.length && left.every((item, index) => equal(item, right[index]));
  }
  if (isObject(left) && isObject(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]));
  }
  return false;
}

/** Visits edits in a shortest UTF-16 alignment. Suffix costs allow forward tie breaking. */
function align(expected: string, actual: string, edit: (offset: number, insertion: boolean) => void): void {
  const m = expected.length;
  const n = actual.length;
  const cost = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m; i >= 0; i--) {
    for (let j = n; j >= 0; j--) {
      cost[i][j] = i === m ? n - j : j === n ? m - i
        : Math.min(cost[i + 1][j + 1] + Number(expected[i] !== actual[j]), cost[i + 1][j] + 1, cost[i][j + 1] + 1);
    }
  }
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && expected[i] === actual[j] && cost[i][j] === cost[i + 1][j + 1]) {
      i++;
      j++;
    } else if (i < m && j < n && cost[i][j] === cost[i + 1][j + 1] + 1) {
      edit(i++, false);
      j++;
    } else if (i < m && cost[i][j] === cost[i + 1][j] + 1) {
      edit(i++, false);
    } else {
      edit(i, true);
      j++;
    }
  }
}

function scoreCase({ case: entry, first, second }: Observation): CaseResult {
  const fields = new Map<string, string>();
  const spans = new Map<string, Span[]>();
  for (const target of entry.targets) {
    const path = JSON.stringify(target.path);
    if (target.kind === 'field') fields.set(path, target.id);
    else {
      const group = spans.get(path);
      if (group) group.push(target);
      else spans.set(path, [target]);
    }
  }
  const covered = new Set<string>();
  let falsePositive = false;
  function visit(expected: Json, actual: Json, path: readonly PathSegment[]): void {
    const key = JSON.stringify(path);
    const field = fields.get(key);
    if (field !== undefined) {
      if (actual === MASK) covered.add(field);
      return;
    }
    if (isArray(expected) && isArray(actual)) {
      if (expected.length !== actual.length) falsePositive = true;
      for (let i = 0; i < Math.min(expected.length, actual.length); i++) visit(expected[i], actual[i], [...path, i]);
    } else if (isObject(expected) && isObject(actual)) {
      for (const member of Object.keys(expected)) {
        if (Object.hasOwn(actual, member)) visit(expected[member], actual[member], [...path, member]);
        else falsePositive = true;
      }
      if (Object.keys(actual).some((member) => !Object.hasOwn(expected, member))) falsePositive = true;
    } else {
      const group = spans.get(key);
      if (group && typeof expected === 'string' && typeof actual === 'string') {
        const owner: (string | undefined)[] = new Array(expected.length);
        let shift = 0;
        for (const span of group.sort((a, b) => a.start - b.start)) {
          const start = span.start + shift;
          owner.fill(span.id, start, start + MASK.length);
          shift += MASK.length - (span.end - span.start);
          covered.add(span.id);
        }
        if (actual !== expected) align(expected, actual, (offset, insertion) => {
          // Both boundary insertions belong to the marker; check the left marker first.
          const id = (insertion ? owner[offset - 1] : undefined) ?? owner[offset];
          if (id === undefined) falsePositive = true;
          else covered.delete(id);
        });
      } else if (expected !== actual) {
        falsePositive = true;
      }
    }
  }
  visit(entry.expected, first, []);
  return {
    id: entry.id, category: entry.category,
    targets: entry.targets.map(({ id }) => ({ id, covered: covered.has(id) })),
    falsePositive, exact: equal(entry.expected, first), idempotent: equal(first, second),
  };
}

function ratio(numerator: number, denominator: number): Ratio {
  return { numerator, denominator, ratio: denominator === 0 ? 'n/a' : numerator / denominator };
}

export function scoreCases(observations: readonly Observation[]): Report {
  if (observations.length === 0) throw new Error('Cannot score empty observations');
  const seen = new Set<string>();
  const cases = observations.map((observation) => {
    const { id } = observation.case;
    if (seen.has(id)) throw new Error(`Cannot score duplicate case '${id}'`);
    seen.add(id);
    return scoreCase(observation);
  });
  const clean = cases.filter((entry) => entry.category === 'clean');
  const positive = cases.filter((entry) => entry.category !== 'clean');
  const targets = positive.flatMap((entry) => entry.targets);
  return {
    reportVersion: 1,
    counts: {
      cases: cases.length, targets: targets.length,
      targetCoverage: ratio(targets.filter((target) => target.covered).length, targets.length),
      falsePositive: ratio(cases.filter((entry) => entry.falsePositive).length, cases.length),
      falsePositiveClean: ratio(clean.filter((entry) => entry.falsePositive).length, clean.length),
      falsePositivePositive: ratio(positive.filter((entry) => entry.falsePositive).length, positive.length),
      exactOutput: ratio(cases.filter((entry) => entry.exact).length, cases.length),
      idempotency: ratio(cases.filter((entry) => entry.idempotent).length, cases.length),
    },
    cases,
  };
}
