// Fixture Scorer double: structurally valid, not the product.
import type { Case } from './cases.ts';

export interface Observation {
  readonly case: Case;
  readonly first: unknown;
  readonly second: unknown;
}

interface CaseResult {
  readonly id: string;
  readonly category: string;
  readonly targets: readonly { readonly id: string; readonly covered: boolean }[];
  readonly falsePositive: boolean;
  readonly exact: boolean;
  readonly idempotent: boolean;
}

export interface Report {
  readonly reportVersion: 1;
  readonly counts: Readonly<Record<string, unknown>>;
  readonly cases: readonly CaseResult[];
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function ratio<T>(list: readonly T[], predicate: (item: T) => boolean): { numerator: number; denominator: number } {
  return { numerator: list.filter(predicate).length, denominator: list.length };
}

export function scoreCases(observations: readonly Observation[]): Report {
  if (observations.length === 0) throw new RangeError('no observations');
  const cases: CaseResult[] = observations.map(({ case: entry, first, second }) => {
    const exact = same(first, entry.expected);
    return {
      id: entry.id,
      category: entry.category,
      targets: entry.targets.map((target) => ({ id: target.id, covered: exact })),
      falsePositive: !exact,
      exact,
      idempotent: same(second, first),
    };
  });
  const clean = cases.filter((result) => result.category === 'clean');
  const positive = cases.filter((result) => result.category !== 'clean');
  return {
    reportVersion: 1,
    counts: {
      cases: cases.length,
      targets: cases.reduce((sum, result) => sum + result.targets.length, 0),
      targetCoverage: ratio(positive.flatMap((result) => result.targets), (target) => target.covered),
      falsePositive: ratio(cases, (result) => result.falsePositive),
      falsePositiveClean: ratio(clean, (result) => result.falsePositive),
      falsePositivePositive: ratio(positive, (result) => result.falsePositive),
      exactOutput: ratio(cases, (result) => result.exact),
      idempotency: ratio(cases, (result) => result.idempotent),
    },
    cases,
  };
}
