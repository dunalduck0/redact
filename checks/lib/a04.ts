import type { Diagnostic } from './diagnostic.ts';

/**
 * A-04 benchmark-gate schema and evaluation, shared unchanged by M-01 fixtures
 * and the live M-03 integration.
 *
 * Inventory: stable case IDs, categories, and per-case target IDs read from
 * `benchmark/cases/*.json` at a revision (one case object per file).
 *
 * Report (stdout of `node benchmark/run.ts`, exactly one JSON document):
 *   {
 *     "reportVersion": 1,
 *     "counts": {
 *       "cases": int, "targets": int,
 *       "targetCoverage" | "falsePositive" | "falsePositiveClean" |
 *       "falsePositivePositive" | "exactOutput" | "idempotency":
 *         { "numerator": int, "denominator": int }
 *     },
 *     "cases": [{
 *       "id": string, "category": string,
 *       "targets": [{ "id": string, "covered": boolean }],
 *       "falsePositive": boolean,   // clean: any change; positive: any unintended change
 *       "exact": boolean,           // first output equals expected
 *       "idempotent": boolean       // second output equals first output
 *     }]
 *   }
 * Additional members are permitted. Counts must agree with the per-case results,
 * but the gate judges only per case and per target.
 */
export const REPORT_VERSION = 1;
export const RATIO_MEASURES = [
  'targetCoverage', 'falsePositive', 'falsePositiveClean', 'falsePositivePositive', 'exactOutput', 'idempotency',
] as const;
export type RatioMeasure = (typeof RATIO_MEASURES)[number];
export const CATEGORIES = ['authorization', 'private-key', 'access-token', 'mixed', 'clean'] as const;

export interface InventoryCase {
  readonly id: string;
  readonly category: string;
  readonly targets: readonly string[];
  readonly source: string;
}

export interface Inventory {
  readonly cases: ReadonlyMap<string, InventoryCase>;
}

export interface CorpusFile {
  /** Repository-relative path, e.g. `benchmark/cases/demo.json`. */
  readonly path: string;
  readonly text: string;
}

export interface Ratio {
  readonly numerator: number;
  readonly denominator: number;
}

export interface ReportTarget {
  readonly id: string;
  readonly covered: boolean;
}

export interface ReportCase {
  readonly id: string;
  readonly category: string;
  readonly targets: readonly ReportTarget[];
  readonly falsePositive: boolean;
  readonly exact: boolean;
  readonly idempotent: boolean;
}

export interface GateReport {
  readonly reportVersion: number;
  readonly counts: { readonly cases: number; readonly targets: number } & Readonly<Record<RatioMeasure, Ratio>>;
  readonly cases: readonly ReportCase[];
}

export interface RunResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Launch failure or timeout, if any. */
  readonly error: string | null;
}

export const EMPTY_INVENTORY: Inventory = { cases: new Map() };
const RUNNER = 'benchmark/run.ts';

function a04(where: string, message: string, remediation: string): Diagnostic {
  return { rule: 'A-04', location: where, message, remediation };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** Builds an inventory from decoded case files; diagnostics describe unusable corpus data. */
export function buildInventory(files: readonly CorpusFile[], label: string): { inventory: Inventory; diagnostics: Diagnostic[] } {
  const cases = new Map<string, InventoryCase>();
  const diagnostics: Diagnostic[] = [];
  const fix = `Correct the ${label} corpus file so it holds one case object with a unique nonempty string id, a category, and targets with unique nonempty string ids.`;
  for (const file of files) {
    let value: unknown;
    try {
      value = JSON.parse(file.text);
    } catch (error) {
      diagnostics.push(a04(`${file.path} (${label})`, `invalid corpus: not valid JSON (${(error as Error).message}).`, fix));
      continue;
    }
    if (!isRecord(value) || typeof value.id !== 'string' || value.id === '' || typeof value.category !== 'string' || !Array.isArray(value.targets)) {
      diagnostics.push(a04(`${file.path} (${label})`, 'invalid corpus: case lacks a string id, string category, or targets array.', fix));
      continue;
    }
    if (cases.has(value.id)) {
      diagnostics.push(a04(`${file.path} (${label})`, `invalid corpus: duplicate case id '${value.id}' (also in ${cases.get(value.id)?.source}).`, fix));
      continue;
    }
    const targets: string[] = [];
    let valid = true;
    value.targets.forEach((target: unknown, index: number) => {
      if (!isRecord(target) || typeof target.id !== 'string' || target.id === '' || targets.includes(target.id)) {
        diagnostics.push(a04(`${file.path} (${label}) targets[${index}]`, `invalid corpus: case '${value.id}' has a missing, empty, or duplicate target id.`, fix));
        valid = false;
        return;
      }
      targets.push(target.id);
    });
    if (valid) cases.set(value.id, { id: value.id, category: value.category, targets, source: file.path });
  }
  return { inventory: { cases }, diagnostics };
}

/** Parses runner stdout as exactly one well-formed report. */
export function parseReport(stdout: string): { report: GateReport | null; diagnostics: Diagnostic[] } {
  const where = `${RUNNER} stdout`;
  const fix = `Emit exactly one JSON report (reportVersion ${REPORT_VERSION}) on stdout and nothing else.`;
  if (stdout.trim() === '') return { report: null, diagnostics: [a04(where, 'missing report: the runner produced no output.', fix)] };
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch (error) {
    return { report: null, diagnostics: [a04(where, `malformed report: stdout is not exactly one JSON document (${(error as Error).message}).`, fix)] };
  }
  const problems: string[] = [];
  const note = (path: string, problem: string): void => {
    problems.push(`${path}: ${problem}`);
  };
  if (!isRecord(value)) {
    note('report', 'must be an object');
  } else {
    if (value.reportVersion !== REPORT_VERSION) note('reportVersion', `must be ${REPORT_VERSION}`);
    const counts = value.counts;
    if (!isRecord(counts)) {
      note('counts', 'must be an object');
    } else {
      if (!isCount(counts.cases)) note('counts.cases', 'must be a nonnegative integer');
      if (!isCount(counts.targets)) note('counts.targets', 'must be a nonnegative integer');
      for (const measure of RATIO_MEASURES) {
        const ratio = counts[measure];
        if (!isRecord(ratio) || !isCount(ratio.numerator) || !isCount(ratio.denominator) || ratio.numerator > ratio.denominator) {
          note(`counts.${measure}`, 'must be { numerator, denominator } nonnegative integers with numerator <= denominator');
        }
      }
    }
    if (!Array.isArray(value.cases)) {
      note('cases', 'must be an array');
    } else {
      value.cases.forEach((entry: unknown, index: number) => {
        const path = `cases[${index}]`;
        if (!isRecord(entry)) return note(path, 'must be an object');
        if (typeof entry.id !== 'string' || entry.id === '') note(`${path}.id`, 'must be a nonempty string');
        if (typeof entry.category !== 'string') note(`${path}.category`, 'must be a string');
        for (const flag of ['falsePositive', 'exact', 'idempotent']) {
          if (typeof entry[flag] !== 'boolean') note(`${path}.${flag}`, 'must be a boolean');
        }
        if (!Array.isArray(entry.targets)) return note(`${path}.targets`, 'must be an array');
        entry.targets.forEach((target: unknown, targetIndex: number) => {
          const targetPath = `${path}.targets[${targetIndex}]`;
          if (!isRecord(target) || typeof target.id !== 'string' || target.id === '' || typeof target.covered !== 'boolean') {
            note(targetPath, 'must be { id: nonempty string, covered: boolean }');
          }
        });
      });
    }
  }
  if (problems.length > 0) {
    return { report: null, diagnostics: problems.map((problem) => a04(where, `malformed report: ${problem}.`, fix)) };
  }
  const report = value as unknown as GateReport;
  const expected = expectedCounts(report.cases);
  const mismatched = (Object.keys(expected) as (keyof typeof expected)[]).filter((key) => {
    const actual = report.counts[key];
    const wanted = expected[key];
    return typeof wanted === 'number'
      ? actual !== wanted
      : (actual as Ratio).numerator !== wanted.numerator || (actual as Ratio).denominator !== wanted.denominator;
  });
  if (mismatched.length > 0) {
    return {
      report: null,
      diagnostics: [a04(where, `malformed report: counts disagree with per-case results (${mismatched.join(', ')}).`, 'Derive counts from the same per-case and per-target results that the report lists.')],
    };
  }
  return { report, diagnostics: [] };
}

export function expectedCounts(cases: readonly ReportCase[]): GateReport['counts'] {
  const clean = cases.filter((entry) => entry.category === 'clean');
  const positive = cases.filter((entry) => entry.category !== 'clean');
  const ratio = (list: readonly ReportCase[], predicate: (entry: ReportCase) => boolean): Ratio => ({
    numerator: list.filter(predicate).length, denominator: list.length,
  });
  const positiveTargets = positive.flatMap((entry) => entry.targets);
  return {
    cases: cases.length,
    targets: cases.reduce((sum, entry) => sum + entry.targets.length, 0),
    targetCoverage: { numerator: positiveTargets.filter((target) => target.covered).length, denominator: positiveTargets.length },
    falsePositive: ratio(cases, (entry) => entry.falsePositive),
    falsePositiveClean: ratio(clean, (entry) => entry.falsePositive),
    falsePositivePositive: ratio(positive, (entry) => entry.falsePositive),
    exactOutput: ratio(cases, (entry) => entry.exact),
    idempotency: ratio(cases, (entry) => entry.idempotent),
  };
}

function duplicates(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
}

function quoteList(ids: readonly string[]): string {
  return ids.map((id) => `'${id}'`).join(', ');
}

/** Requires every base case and target ID to remain at head. */
export function compareInventories(base: Inventory, head: Inventory): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const fix = 'Restore the removed case or target; case and target IDs are stable and added cases cannot compensate.';
  for (const baseCase of base.cases.values()) {
    const headCase = head.cases.get(baseCase.id);
    if (!headCase) {
      diagnostics.push(a04(`case '${baseCase.id}'`, `criterion retention: case '${baseCase.id}' exists at base (${baseCase.source}) but was removed at head.`, fix));
      continue;
    }
    const removed = baseCase.targets.filter((id) => !headCase.targets.includes(id));
    if (removed.length > 0) {
      diagnostics.push(a04(`case '${baseCase.id}'`, `criterion retention: target(s) ${quoteList(removed)} of case '${baseCase.id}' were removed at head.`, fix));
    }
  }
  return diagnostics;
}

/** Requires the report to list every head case and target exactly once, and nothing else. */
export function compareReportToInventory(report: GateReport, head: Inventory): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const fix = 'Run the full corpus; every case and target must be reported exactly once.';
  const ids = report.cases.map((entry) => entry.id);
  for (const id of duplicates(ids)) diagnostics.push(a04(`report case '${id}'`, `criterion completeness: case '${id}' is reported more than once.`, fix));
  for (const id of head.cases.keys()) {
    if (!ids.includes(id)) diagnostics.push(a04(`report case '${id}'`, `criterion completeness: case '${id}' is missing from the report (skipped).`, fix));
  }
  for (const entry of report.cases) {
    const inventoryCase = head.cases.get(entry.id);
    if (!inventoryCase) {
      diagnostics.push(a04(`report case '${entry.id}'`, `criterion completeness: case '${entry.id}' is not in the head corpus.`, fix));
      continue;
    }
    if (entry.category !== inventoryCase.category) {
      diagnostics.push(a04(`report case '${entry.id}'`, `criterion completeness: category '${entry.category}' differs from corpus category '${inventoryCase.category}'.`, fix));
    }
    const targetIds = entry.targets.map((target) => target.id);
    const duplicated = duplicates(targetIds);
    const skipped = inventoryCase.targets.filter((id) => !targetIds.includes(id));
    const unknown = targetIds.filter((id) => !inventoryCase.targets.includes(id));
    if (duplicated.length > 0) diagnostics.push(a04(`report case '${entry.id}'`, `criterion completeness: target(s) ${quoteList(duplicated)} reported more than once.`, fix));
    if (skipped.length > 0) diagnostics.push(a04(`report case '${entry.id}'`, `criterion completeness: target(s) ${quoteList(skipped)} missing from the report (skipped).`, fix));
    if (unknown.length > 0) diagnostics.push(a04(`report case '${entry.id}'`, `criterion completeness: target(s) ${quoteList(unknown)} are not in the head corpus.`, fix));
  }
  return diagnostics;
}

/** Per-case and per-target regression judgment of a complete report. */
export function judgeReport(report: GateReport): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const entry of report.cases) {
    const where = `report case '${entry.id}'`;
    const uncovered = entry.targets.filter((target) => !target.covered).map((target) => target.id);
    if (uncovered.length > 0) {
      diagnostics.push(a04(where, `criterion target-coverage: case '${entry.id}' target(s) ${quoteList(uncovered)} not covered.`, 'Redact every labeled target with exactly [REDACTED].'));
    }
    if (entry.falsePositive) {
      diagnostics.push(a04(where, entry.category === 'clean'
        ? `criterion false-positive: clean control '${entry.id}' was changed.`
        : `criterion false-positive: case '${entry.id}' has an unintended (collateral) change.`,
      'Leave unlabeled content unchanged.'));
    }
    if (!entry.exact) {
      diagnostics.push(a04(where, `criterion exact-output: case '${entry.id}' first output differs from expected.`, 'Produce exactly the expected output.'));
    }
    if (!entry.idempotent) {
      diagnostics.push(a04(where, `criterion idempotency: case '${entry.id}' second output differs from the first.`, 'Make redaction idempotent.'));
    }
  }
  return diagnostics;
}

/** Full A-04 evaluation of a runner execution against base and head inventories; empty means pass. */
export function evaluateRun(input: { readonly base: Inventory; readonly head: Inventory; readonly run: RunResult }): Diagnostic[] {
  const { base, head, run } = input;
  const runFix = 'Fix the runner or corpus so `node benchmark/run.ts` exits zero with one complete report; partial results are never accepted.';
  if (run.error !== null) return [a04(RUNNER, `runner error: ${run.error}.`, runFix)];
  if (run.exitCode !== 0) {
    return [a04(RUNNER, `runner error: exited with ${run.exitCode === null ? `signal ${run.signal}` : `code ${run.exitCode}`}; no partial results accepted.`, runFix)];
  }
  if (head.cases.size === 0) return [a04('benchmark/cases/', 'empty corpus: the head corpus has no cases.', 'Check in the full corpus.')];
  const { report, diagnostics } = parseReport(run.stdout);
  if (report === null) return diagnostics;
  const structural = [...compareInventories(base, head), ...compareReportToInventory(report, head)];
  if (structural.length > 0) return structural;
  return judgeReport(report);
}
