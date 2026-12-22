export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };
export type Category = 'authorization' | 'private-key' | 'access-token' | 'mixed' | 'clean';
export type PathSegment = string | number;

export type Target =
  | { readonly id: string; readonly kind: 'field'; readonly path: readonly PathSegment[] }
  | { readonly id: string; readonly kind: 'span'; readonly path: readonly PathSegment[]; readonly start: number; readonly end: number };

export interface Case {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly category: Category;
  readonly input: Json;
  readonly expected: Json;
  readonly targets: readonly Target[];
}

type Span = Extract<Target, { kind: 'span' }>;

const MASK = '[REDACTED]';
const CATEGORIES: readonly string[] = ['authorization', 'private-key', 'access-token', 'mixed', 'clean'];
const CASE_MEMBERS: readonly string[] = ['schemaVersion', 'id', 'category', 'input', 'expected', 'targets'];
const TARGET_MEMBERS = { field: ['id', 'kind', 'path'], span: ['id', 'kind', 'path', 'start', 'end'] } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pathText(base: string, path: readonly PathSegment[]): string {
  return base + path.map((segment) => (typeof segment === 'number' ? `[${segment}]` : `.${segment}`)).join('');
}

/** Returns why `value` is not a finite JSON tree (plain objects, dense arrays, enumerable data properties), or null. */
function jsonProblem(value: unknown, base: string): string | null {
  const ancestors = new Set<object>();
  const visit = (node: unknown, path: PathSegment[]): string | null => {
    const at = pathText(base, path);
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return null;
    if (typeof node === 'number') return Number.isFinite(node) ? null : `${at} is a non-finite number`;
    if (typeof node !== 'object') return `${at} is ${typeof node}, not JSON`;
    if (ancestors.has(node)) return `${at} is a cycle`;
    const isArray = Array.isArray(node);
    const prototype = Object.getPrototypeOf(node);
    if (isArray ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
      return `${at} is not a plain ${isArray ? 'array' : 'object'}`;
    }
    ancestors.add(node);
    const keys = Reflect.ownKeys(node).filter((key) => !(isArray && key === 'length'));
    for (const [index, key] of keys.entries()) {
      if (typeof key !== 'string') return `${at} has a symbol key`;
      if (isArray && key !== String(index)) return `${at} is sparse or has a non-index property`;
      const segment = isArray ? index : key;
      const descriptor = Object.getOwnPropertyDescriptor(node, key) as PropertyDescriptor;
      if (!('value' in descriptor) || !descriptor.enumerable) return `${pathText(base, [...path, segment])} is not an enumerable data property`;
      const problem = visit(descriptor.value, [...path, segment]);
      if (problem !== null) return problem;
    }
    if (isArray && keys.length !== (node as unknown[]).length) return `${at} is sparse`;
    ancestors.delete(node);
    return null;
  };
  return visit(value, []);
}

export function assertJson(value: unknown): void {
  const problem = jsonProblem(value, 'value');
  if (problem !== null) throw new TypeError(`not JSON: ${problem}`);
}

function clone(value: Json): Json {
  if (Array.isArray(value)) return value.map(clone);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item as Json)]));
  return value;
}

function equal(left: Json, right: Json): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => equal(item, right[index] as Json));
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equal(left[key] as Json, right[key] as Json));
}

function lookup(root: Json, path: readonly PathSegment[]): { readonly value: Json } | null {
  let node = root;
  for (const segment of path) {
    if (typeof segment === 'number' ? !Array.isArray(node) || segment >= node.length : !isRecord(node) || !Object.hasOwn(node, segment)) return null;
    node = (node as Record<PathSegment, Json>)[segment] as Json;
  }
  return { value: node };
}

/** Replaces the node at `path` inside a private copy `root` and returns the new root. */
function replaceAt(root: Json, path: readonly PathSegment[], value: Json): Json {
  if (path.length === 0) return value;
  const parent = (lookup(root, path.slice(0, -1)) as { readonly value: Json }).value as Record<PathSegment, Json>;
  parent[path.at(-1) as PathSegment] = value;
  return root;
}

function splitsSurrogate(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function hasPrefix(path: readonly PathSegment[], prefix: readonly PathSegment[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => segment === path[index]);
}

function parseTarget(raw: unknown, input: Json, fail: (reason: string) => never): Target {
  if (!isRecord(raw)) return fail('target must be an object');
  if (typeof raw.id !== 'string' || raw.id === '') return fail('id must be a nonempty string');
  const kind = raw.kind;
  if (kind !== 'field' && kind !== 'span') return fail(`kind must be 'field' or 'span'`);
  const members: readonly string[] = TARGET_MEMBERS[kind];
  for (const key of Object.keys(raw)) if (!members.includes(key)) fail(`${kind} target has unexpected member '${key}'`);
  const path = raw.path;
  if (!Array.isArray(path) || !path.every((segment) => typeof segment === 'string' || (Number.isInteger(segment) && segment >= 0))) {
    return fail('path must be an array of string keys and nonnegative integer indices');
  }
  const segments: PathSegment[] = [...path];
  const located = lookup(input, segments);
  if (located === null) return fail(`path ${pathText('input', segments)} does not exist`);
  if (kind === 'field') {
    if (typeof segments.at(-1) !== 'string') fail('a field target must select an object member, not the root or an array element');
    if (located.value === MASK) fail('field selects content already equal to the mask');
    return { id: raw.id, kind, path: segments };
  }
  const text = located.value;
  if (typeof text !== 'string') return fail(`span path ${pathText('input', segments)} must select a string`);
  const { start, end } = raw;
  if (!Number.isInteger(start)) return fail('span start must be an integer JSON number');
  if (!Number.isInteger(end)) return fail('span end must be an integer JSON number');
  const [from, to] = [start as number, end as number];
  if (from < 0 || from >= to || to > text.length) fail(`span start ${from} and end ${to} must satisfy 0 <= start < end <= ${text.length}`);
  if (splitsSurrogate(text, from) || splitsSurrogate(text, to)) fail('span endpoint splits a surrogate pair');
  if (text.slice(from, to) === MASK) fail('span selects content already equal to the mask');
  return { id: raw.id, kind, path: segments, start: from, end: to };
}

function parseCase(raw: unknown, index: number, seen: Set<string>): Case {
  let context = `corpus[${index}]`;
  const fail = (reason: string): never => {
    throw new Error(`${context}: ${reason}`);
  };
  if (!isRecord(raw)) return fail('case must be an object');
  if (typeof raw.id !== 'string' || raw.id === '') return fail('id must be a nonempty string');
  const id = raw.id;
  context += ` (case '${id}')`;
  if (seen.has(id)) fail(`duplicate case id '${id}'`);
  seen.add(id);
  for (const key of Object.keys(raw)) if (!CASE_MEMBERS.includes(key)) fail(`unknown member '${key}'`);
  for (const key of CASE_MEMBERS) if (!Object.hasOwn(raw, key)) fail(`missing member '${key}'`);
  if (raw.schemaVersion !== 1) fail(`unsupported schemaVersion ${String(raw.schemaVersion)}; expected 1`);
  const category = raw.category;
  if (typeof category !== 'string' || !CATEGORIES.includes(category)) return fail(`category must be one of ${CATEGORIES.join(', ')}`);
  for (const key of ['input', 'expected', 'targets']) {
    const problem = jsonProblem(raw[key], key);
    if (problem !== null) fail(problem);
  }
  const input = raw.input as Json;
  const expected = raw.expected as Json;
  if (!Array.isArray(raw.targets)) return fail('targets must be an array');
  if (category === 'clean' && raw.targets.length > 0) fail('targets: a clean case must have no targets');
  if (category !== 'clean' && raw.targets.length === 0) fail(`targets: a ${category} case needs at least one target`);
  const ids = new Set<string>();
  const targets = raw.targets.map((rawTarget: unknown, position: number) => {
    const where = (reason: string): never => fail(`targets[${position}]: ${reason}`);
    const target = parseTarget(rawTarget, input, where);
    if (ids.has(target.id)) where(`duplicate target id '${target.id}'`);
    ids.add(target.id);
    return target;
  });
  targets.forEach((target, position) => {
    if (targets.some((other) => other !== target && other.kind === 'field' && hasPrefix(target.path, other.path))) {
      fail(`targets[${position}]: target '${target.id}' occurs inside a selected field`);
    }
  });
  const spans = targets.map((target, position) => ({ target, position }))
    .filter((entry): entry is { target: Span; position: number } => entry.target.kind === 'span')
    .sort((left, right) => {
      const [a, b] = [JSON.stringify(left.target.path), JSON.stringify(right.target.path)];
      return a === b ? left.target.start - right.target.start : a < b ? -1 : 1;
    });
  spans.forEach(({ target, position }, order) => {
    const previous = spans[order - 1]?.target;
    if (previous && JSON.stringify(previous.path) === JSON.stringify(target.path) && target.start < previous.end) {
      fail(`targets[${position}]: span '${target.id}' overlaps span '${previous.id}'`);
    }
  });
  let reconstructed = clone(input);
  for (const { target } of [...spans].reverse()) {
    const text = (lookup(reconstructed, target.path) as { readonly value: Json }).value as string;
    reconstructed = replaceAt(reconstructed, target.path, text.slice(0, target.start) + MASK + text.slice(target.end));
  }
  for (const target of targets) if (target.kind === 'field') reconstructed = replaceAt(reconstructed, target.path, MASK);
  if (!equal(reconstructed, expected)) fail('expected disagrees with the replacements reconstructed from input and targets');
  return { schemaVersion: 1, id, category: category as Category, input: clone(input), expected: clone(expected), targets };
}

/** Validates the complete decoded corpus without I/O; throws on the first invalid case with its index, ID, path, and reason. */
export function parseCases(raw: unknown): readonly Case[] {
  if (!Array.isArray(raw)) throw new TypeError('corpus must be an array of case objects');
  if (raw.length === 0) throw new Error('corpus is empty; at least one case is required');
  const seen = new Set<string>();
  return raw.map((entry, index) => parseCase(entry, index, seen));
}
