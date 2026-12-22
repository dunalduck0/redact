import { deepCopy, deepEqual, jsonProblem } from '../../lib/json.ts';
import type { A02Detector, A02Subject } from '../../lib/a02.ts';

/**
 * Harness double for the A-02 boundary: validates the complete decoded corpus
 * like Cases, then runs the detector twice per case like BenchmarkRunner.
 * Options disable individual safeguards so the shared suite can be shown to
 * detect each defect. This is evidence about the harness, not about product code.
 */
export interface DoubleOptions {
  readonly validateBeforeRunning?: boolean;
  readonly checkMutation?: boolean;
  readonly validateOutputs?: boolean;
  readonly contextualErrors?: boolean;
}

const MASK = '[REDACTED]';
const CATEGORIES = new Set(['authorization', 'private-key', 'access-token', 'mixed', 'clean']);

interface DoubleTarget {
  readonly id: string;
  readonly kind: 'field' | 'span';
  readonly path: readonly (string | number)[];
  readonly start?: number;
  readonly end?: number;
}

interface DoubleCase {
  readonly id: string;
  readonly category: string;
  readonly input: unknown;
  readonly expected: unknown;
  readonly targets: readonly DoubleTarget[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function get(root: unknown, path: readonly (string | number)[]): { found: boolean; value: unknown } {
  let node = root;
  for (const segment of path) {
    if (typeof segment === 'number' ? !Array.isArray(node) || segment >= node.length : !isRecord(node) || !Object.hasOwn(node, segment)) {
      return { found: false, value: undefined };
    }
    node = (node as Record<string | number, unknown>)[segment];
  }
  return { found: true, value: node };
}

function set(root: unknown, path: readonly (string | number)[], value: unknown): unknown {
  if (path.length === 0) return value;
  let node = root as Record<string | number, unknown>;
  for (const segment of path.slice(0, -1)) node = node[segment] as Record<string | number, unknown>;
  node[path.at(-1) as string | number] = value;
  return root;
}

function isSurrogateSplit(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function validateCase(raw: unknown, index: number, seen: Set<string>): DoubleCase {
  const fail = (reason: string): never => {
    throw new Error(`corpus[${index}]: ${reason}`);
  };
  if (!isRecord(raw)) fail('case must be an object');
  const entry = raw as Record<string, unknown>;
  if (entry.schemaVersion !== 1) fail('unsupported schemaVersion');
  if (typeof entry.id !== 'string' || entry.id === '') fail('id must be a nonempty string');
  const id = entry.id as string;
  if (seen.has(id)) fail(`duplicate case id '${id}'`);
  seen.add(id);
  if (typeof entry.category !== 'string' || !CATEGORIES.has(entry.category)) fail(`case '${id}': invalid category`);
  for (const key of ['input', 'expected']) {
    const problem = jsonProblem(entry[key]);
    if (problem !== null || !(key in entry)) fail(`case '${id}': ${key} is not JSON (${problem})`);
  }
  if (!Array.isArray(entry.targets)) fail(`case '${id}': targets must be an array`);
  const targets = entry.targets as unknown[];
  if ((entry.category === 'clean') !== (targets.length === 0)) fail(`case '${id}': clean cases have no targets and others need at least one`);
  const targetIds = new Set<string>();
  const parsed: DoubleTarget[] = targets.map((value, targetIndex) => {
    const where = `case '${id}' targets[${targetIndex}]`;
    if (!isRecord(value) || typeof value.id !== 'string' || value.id === '' || targetIds.has(value.id)) fail(`${where}: missing, empty, or duplicate id`);
    const target = value as Record<string, unknown>;
    targetIds.add(target.id as string);
    const path = target.path;
    if (!Array.isArray(path) || !path.every((segment) => typeof segment === 'string' || (Number.isInteger(segment) && (segment as number) >= 0))) {
      fail(`${where}: invalid path`);
    }
    if (target.kind === 'field') {
      if ('start' in target || 'end' in target) fail(`${where}: field target must not have start or end`);
      if ((path as unknown[]).length === 0 || typeof (path as unknown[]).at(-1) !== 'string') fail(`${where}: field target must select an object member`);
      const located = get(entry.input, path as (string | number)[]);
      if (!located.found) fail(`${where}: field path does not exist`);
      if (located.value === MASK) fail(`${where}: selected content already equals the mask`);
      return { id: target.id as string, kind: 'field', path: path as (string | number)[] };
    }
    if (target.kind !== 'span') fail(`${where}: kind must be field or span`);
    const located = get(entry.input, path as (string | number)[]);
    if (!located.found || typeof located.value !== 'string') fail(`${where}: span path must select a string`);
    const text = located.value as string;
    const { start, end } = target;
    if (!Number.isInteger(start) || !Number.isInteger(end)) fail(`${where}: start and end must be integers`);
    if ((start as number) < 0 || (start as number) >= (end as number) || (end as number) > text.length) fail(`${where}: invalid span endpoints`);
    if (isSurrogateSplit(text, start as number) || isSurrogateSplit(text, end as number)) fail(`${where}: endpoint splits a surrogate pair`);
    if (text.slice(start as number, end as number) === MASK) fail(`${where}: selected content already equals the mask`);
    return { id: target.id as string, kind: 'span', path: path as (string | number)[], start: start as number, end: end as number };
  });
  const fields = parsed.filter((target) => target.kind === 'field');
  for (const target of parsed) {
    const inside = fields.some((field) => field !== target && field.path.length <= target.path.length &&
      field.path.every((segment, position) => segment === target.path[position]));
    if (inside) fail(`case '${id}' target '${target.id}': occurs inside a selected field`);
  }
  let reconstructed = deepCopy(entry.input);
  for (const field of fields) reconstructed = set(reconstructed, field.path, MASK);
  const spansByPath = new Map<string, DoubleTarget[]>();
  for (const span of parsed.filter((target) => target.kind === 'span')) {
    const key = JSON.stringify(span.path);
    spansByPath.set(key, [...(spansByPath.get(key) ?? []), span]);
  }
  for (const spans of spansByPath.values()) {
    const ordered = [...spans].sort((left, right) => (left.start as number) - (right.start as number));
    for (let position = 1; position < ordered.length; position += 1) {
      if ((ordered[position] as DoubleTarget).start as number < ((ordered[position - 1] as DoubleTarget).end as number)) {
        fail(`case '${id}' target '${(ordered[position] as DoubleTarget).id}': overlapping spans`);
      }
    }
    const path = (ordered[0] as DoubleTarget).path;
    let text = get(entry.input, path).value as string;
    for (const span of [...ordered].reverse()) text = text.slice(0, span.start) + MASK + text.slice(span.end);
    reconstructed = set(reconstructed, path, text);
  }
  if (!deepEqual(reconstructed, entry.expected)) fail(`case '${id}': expected output disagrees with the labeled targets`);
  return { id, category: entry.category as string, input: entry.input, expected: entry.expected, targets: parsed };
}

export function parseCorpus(raw: unknown): DoubleCase[] {
  if (!Array.isArray(raw)) throw new Error('corpus must be an array of cases');
  if (raw.length === 0) throw new Error('corpus is empty');
  const seen = new Set<string>();
  return raw.map((entry, index) => validateCase(entry, index, seen));
}

export function createDouble(options: DoubleOptions = {}): A02Subject {
  const {
    validateBeforeRunning = true, checkMutation = true, validateOutputs = true, contextualErrors = true,
  } = options;
  const context = (entry: DoubleCase, invocation: number): string => (contextualErrors ? `case '${entry.id}' invocation ${invocation}: ` : '');
  const invoke = (entry: DoubleCase, invocation: number, argument: unknown, detector: A02Detector): unknown => {
    const before = deepCopy(argument);
    let result: unknown;
    try {
      result = detector(argument);
    } catch (error) {
      throw new Error(`${context(entry, invocation)}detector threw: ${(error as Error).message}`, { cause: error });
    }
    if (checkMutation && (jsonProblem(argument) !== null || !deepEqual(argument, before))) {
      throw new Error(`${context(entry, invocation)}detector observably mutated its argument`);
    }
    if (validateOutputs) {
      const problem = jsonProblem(result);
      if (problem !== null) throw new Error(`${context(entry, invocation)}result is not JSON: ${problem}`);
      return deepCopy(result);
    }
    return result;
  };
  return {
    name: `harness double${Object.keys(options).length > 0 ? ` ${JSON.stringify(options)}` : ''}`,
    run: (raw, detector) => {
      const observations: { id: string; first: unknown; second: unknown }[] = [];
      const runCase = (entry: DoubleCase): void => {
        const first = invoke(entry, 1, deepCopy(entry.input), detector);
        const second = invoke(entry, 2, validateOutputs ? deepCopy(first) : first, detector);
        observations.push({ id: entry.id, first, second });
      };
      if (validateBeforeRunning) {
        for (const entry of parseCorpus(raw)) runCase(entry);
      } else {
        if (!Array.isArray(raw) || raw.length === 0) throw new Error('corpus must be a nonempty array');
        const seen = new Set<string>();
        raw.forEach((entry, index) => runCase(validateCase(entry, index, seen)));
      }
      return { observations };
    },
  };
}
