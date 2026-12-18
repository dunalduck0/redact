import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { loadInvalidCorpora, loadValidCorpus, NON_JSON_RESULTS } from './lib/a02.ts';
import { deepCopy } from './lib/json.ts';
import { assertJson, parseCases } from '../benchmark/cases.ts';

const MASK = '[REDACTED]';
const CORPUS = new URL('../benchmark/cases/', import.meta.url);

function loadCorpus(): { file: string; value: unknown }[] {
  return readdirSync(CORPUS).filter((name) => name.endsWith('.json')).sort()
    .map((name) => ({ file: name, value: JSON.parse(readFileSync(new URL(name, CORPUS), 'utf8')) as unknown }));
}

const ROOT_TEXT = 'accessTokenValue=DEMO_ONE; accessTokenValue=DEMO_TWO; tokenCount=2';

function rootSpans(...pairs: (readonly [unknown, unknown])[]): Record<string, unknown> {
  return {
    schemaVersion: 1, id: 'root-spans', category: 'access-token', input: ROOT_TEXT,
    expected: 'accessTokenValue=[REDACTED]; accessTokenValue=[REDACTED]; tokenCount=2',
    targets: pairs.map(([start, end], index) => ({ id: `access-token-${index + 1}`, kind: 'span', path: [], start, end })),
  };
}

const FIELDS = {
  schemaVersion: 1, id: 'adjacent-fields', category: 'mixed',
  input: { items: [{ authorizationHeader: 'Bearer DEMO_H', privateKeyPem: 'DEMO_K', tokenCount: 2 }] },
  expected: { items: [{ authorizationHeader: MASK, privateKeyPem: MASK, tokenCount: 2 }] },
  targets: [
    { id: 'auth', kind: 'field', path: ['items', 0, 'authorizationHeader'] },
    { id: 'key', kind: 'field', path: ['items', 0, 'privateKeyPem'] },
  ],
};

const CLEAN = { schemaVersion: 1, id: 'clean', category: 'clean', input: { tokenCount: 3 }, expected: { tokenCount: 3 }, targets: [] };

const ADJACENT = {
  schemaVersion: 1, id: 'adjacent-spans', category: 'access-token', input: { log: 'DEMO_ADEMO_B' }, expected: { log: '[REDACTED][REDACTED]' },
  targets: [{ id: 'a', kind: 'span', path: ['log'], start: 0, end: 6 }, { id: 'b', kind: 'span', path: ['log'], start: 6, end: 12 }],
};

function withCase(entry: Record<string, unknown>, change: (copy: Record<string, unknown> & { targets: Record<string, unknown>[] }) => void): unknown[] {
  const copy = deepCopy(entry) as Record<string, unknown> & { targets: Record<string, unknown>[] };
  change(copy);
  return [CLEAN, copy];
}

function rejects(raw: unknown, pattern: RegExp): void {
  assert.throws(() => parseCases(raw), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, pattern);
    return true;
  });
}

describe('C-02 parseCases accepts valid corpora', () => {
  test('the checked-in corpus validates with stable, unique IDs', () => {
    const files = loadCorpus();
    const cases = parseCases(files.map((entry) => entry.value));
    assert.equal(cases.length, files.length);
    assert.deepEqual(cases.map((entry) => `${entry.id}.json`), files.map((entry) => entry.file), 'each file is named after its case id');
    for (const category of ['authorization', 'private-key', 'access-token', 'mixed', 'clean']) {
      assert.ok(cases.some((entry) => entry.category === category), `corpus lacks a ${category} case`);
    }
    assert.ok(cases.some((entry) => typeof entry.input === 'string'), 'corpus lacks a root string');
    assert.ok(cases.some((entry) => Array.isArray(entry.input)), 'corpus lacks a root array');
  });

  test('issue #2 case and its clean control are authored as specified', () => {
    const byId = new Map(parseCases(loadCorpus().map((entry) => entry.value)).map((entry) => [entry.id, entry]));
    const acronyms = byId.get('structured-acronym-boundaries-001');
    assert.ok(acronyms);
    assert.equal(acronyms.category, 'mixed');
    assert.deepStrictEqual(acronyms.input, { HTTPAuthorizationHeader: 'DEMO_OPAQUE_A', HTTPPrivateKeyPem: 'DEMO_OPAQUE_B', APIAccessTokenValue: 'DEMO_OPAQUE_C', tokenCount: 3 });
    assert.deepStrictEqual(acronyms.expected, { HTTPAuthorizationHeader: MASK, HTTPPrivateKeyPem: MASK, APIAccessTokenValue: MASK, tokenCount: 3 });
    assert.deepEqual(acronyms.targets.map((target) => [target.kind, target.path]), [
      ['field', ['HTTPAuthorizationHeader']], ['field', ['HTTPPrivateKeyPem']], ['field', ['APIAccessTokenValue']],
    ]);
    const control = [...byId.values()].find((entry) => entry.category === 'clean' && JSON.stringify(entry.input) === '{"tokenCount":3}');
    assert.ok(control, 'clean control { tokenCount: 3 } is missing');
  });

  test('design root example accepts exactly the spans [17,25) and [44,52)', () => {
    const [parsed] = parseCases([rootSpans([17, 25], [44, 52])]);
    assert.deepEqual(parsed?.targets.map((target) => target.kind === 'span' && [target.start, target.end]), [[17, 25], [44, 52]]);
    rejects([rootSpans([17, 24], [44, 52])], /root-spans.*expected/);
    rejects([rootSpans([17, 25])], /root-spans.*expected/);
  });

  test('adjacent fields, adjacent spans, and a clean control validate without mutation', () => {
    const raw = [FIELDS, ADJACENT, CLEAN];
    const before = deepCopy(raw);
    const cases = parseCases(raw);
    assert.deepStrictEqual(raw, before, 'parseCases mutated its input');
    assert.deepEqual(cases.map((entry) => [entry.id, entry.targets.map((target) => target.id)]), [
      ['adjacent-fields', ['auth', 'key']], ['adjacent-spans', ['a', 'b']], ['clean', []],
    ]);
    assert.notEqual(cases[0]?.input, FIELDS.input, 'returned cases must not alias the raw input');
  });

  test('the shared M-01 A-02 valid corpus validates', () => {
    assert.deepEqual(parseCases(loadValidCorpus()).map((entry) => entry.id), ['a02-field', 'a02-span', 'a02-clean']);
  });
});

describe('C-02 parseCases rejects invalid corpora with context', () => {
  const invalid: readonly (readonly [string, unknown, RegExp])[] = [
    ['empty corpus', [], /corpus.*empty/],
    ['non-array corpus', { cases: [] }, /corpus.*array/],
    ['non-object case', [CLEAN, 'DEMO'], /corpus\[1\].*object/],
    ['duplicate case ID', [CLEAN, CLEAN], /corpus\[1\].*'clean'.*duplicate/],
    ['empty case ID', withCase(FIELDS, (c) => { c.id = ''; }), /corpus\[1\].*id/],
    ['unsupported version', withCase(FIELDS, (c) => { c.schemaVersion = 2; }), /adjacent-fields.*schemaVersion/],
    ['unknown category', withCase(FIELDS, (c) => { c.category = 'password'; }), /adjacent-fields.*category/],
    ['unknown member', withCase(FIELDS, (c) => { c.note = 'DEMO'; }), /adjacent-fields.*note/],
    ['missing expected', withCase(FIELDS, (c) => { delete c.expected; }), /adjacent-fields.*expected/],
    ['non-JSON input', withCase(FIELDS, (c) => { c.input = { value: Number.NaN }; }), /adjacent-fields.*input\.value/],
    ['clean control with an expected edit', withCase(CLEAN, (c) => { c.id = 'clean-2'; c.expected = { tokenCount: 4 }; }), /clean-2.*expected/],
    ['clean control with a target', withCase(CLEAN, (c) => { c.id = 'clean-2'; c.targets = [{ id: 't', kind: 'field', path: ['tokenCount'] }]; }), /clean-2.*targets/],
    ['positive case without targets', withCase(FIELDS, (c) => { c.targets = []; }), /adjacent-fields.*targets/],
    ['unlabelled expected edit', withCase(FIELDS, (c) => { (c.expected as { items: { tokenCount: number }[] }).items[0]!.tokenCount = 3; }), /adjacent-fields.*expected/],
    ['duplicate target ID', withCase(FIELDS, (c) => { c.targets[1]!.id = 'auth'; }), /adjacent-fields.*targets\[1\].*id/],
    ['empty target ID', withCase(FIELDS, (c) => { c.targets[0]!.id = ''; }), /adjacent-fields.*targets\[0\].*id/],
    ['unknown kind', withCase(FIELDS, (c) => { c.targets[0]!.kind = 'regex'; }), /targets\[0\].*kind/],
    ['field with start', withCase(FIELDS, (c) => { c.targets[0]!.start = 0; }), /targets\[0\].*field.*start/],
    ['field with end', withCase(FIELDS, (c) => { c.targets[1]!.end = 3; }), /targets\[1\].*field.*end/],
    ['field selecting the root', withCase(FIELDS, (c) => { c.targets[0]!.path = []; }), /targets\[0\].*object member/],
    ['field selecting an array element', withCase(FIELDS, (c) => { c.targets[0]!.path = ['items', 0]; }), /targets\[0\].*object member/],
    ['field path that does not exist', withCase(FIELDS, (c) => { c.targets[0]!.path = ['items', 1, 'authorizationHeader']; }), /targets\[0\].*path/],
    ['string index into an array', withCase(FIELDS, (c) => { c.targets[0]!.path = ['items', '0', 'authorizationHeader']; }), /targets\[0\].*path/],
    ['negative path index', withCase(FIELDS, (c) => { c.targets[0]!.path = ['items', -1, 'authorizationHeader']; }), /targets\[0\].*path/],
    ['target inside a selected field', withCase(FIELDS, (c) => { c.targets[1] = { id: 'inner', kind: 'span', path: ['items', 0, 'authorizationHeader'], start: 0, end: 6 }; }), /targets\[1\].*inside/],
    ['label selecting the mask', [CLEAN, { ...CLEAN, id: 'masked', category: 'access-token', input: { accessTokenValue: MASK }, expected: { accessTokenValue: MASK }, targets: [{ id: 't', kind: 'field', path: ['accessTokenValue'] }] }], /masked.*targets\[0\].*mask/],
    ['missing start', [rootSpans([undefined, 25], [44, 52])], /targets\[0\].*start/],
    ['missing end', [rootSpans([17, undefined], [44, 52])], /targets\[0\].*end/],
    ['fractional start', [rootSpans([17.5, 25], [44, 52])], /targets\[0\].*start/],
    ['string start', [rootSpans(['17', 25], [44, 52])], /targets\[0\].*start/],
    ['negative start', [rootSpans([-1, 25], [44, 52])], /targets\[0\].*start/],
    ['start equal to end', [rootSpans([25, 25], [44, 52])], /targets\[0\].*start/],
    ['start after end', [rootSpans([25, 17], [44, 52])], /targets\[0\].*start/],
    ['end beyond the string', [rootSpans([17, 25], [44, 99])], /targets\[1\].*end/],
    ['overlapping spans', [rootSpans([17, 25], [20, 30])], /targets\[1\].*overlap/],
    ['span on a non-string', withCase(FIELDS, (c) => { c.targets = [{ id: 's', kind: 'span', path: ['items', 0, 'tokenCount'], start: 0, end: 1 }]; }), /targets\[0\].*string/],
  ];
  for (const [name, raw, pattern] of invalid) test(name, () => rejects(raw, pattern));

  test('span endpoints may not split a surrogate pair', () => {
    const pair = '\u{1F512}';
    const entry = (start: number, end: number): unknown[] => [{
      schemaVersion: 1, id: 'surrogate', category: 'access-token', input: `a${pair}b`, expected: `a${pair}b`.slice(0, start) + MASK + `a${pair}b`.slice(end),
      targets: [{ id: 't', kind: 'span', path: [], start, end }],
    }];
    assert.equal(parseCases(entry(1, 3)).length, 1);
    rejects(entry(2, 4), /surrogate.*targets\[0\].*surrogate/);
    rejects(entry(0, 2), /surrogate.*targets\[0\].*surrogate/);
  });

  for (const fixture of loadInvalidCorpora()) {
    test(`shared M-01 invalid corpus '${fixture.name}' is rejected`, () => assert.throws(() => parseCases(fixture.raw), Error));
  }
});

describe('C-02 assertJson', () => {
  test('accepts finite JSON trees', () => {
    for (const value of [null, 'DEMO', 0, false, [], {}, { a: [1, { b: 'DEMO' }] }, JSON.parse('{"__proto__":1}') as unknown]) assertJson(value);
  });
  for (const result of NON_JSON_RESULTS) {
    test(`rejects ${result.name}`, () => assert.throws(() => assertJson(result.make()), Error));
  }
});
