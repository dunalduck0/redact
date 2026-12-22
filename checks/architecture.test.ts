import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatDiagnostic } from './lib/diagnostic.ts';
import { lintTree } from './lib/lint.ts';
import { analyzeModule } from './lib/source.ts';
import { tokenize } from './lib/tokens.ts';
import { memoryTree, readFiles } from './lib/tree.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = fileURLToPath(new URL('./fixtures/architecture/', import.meta.url));
const VALID = readFiles(join(FIXTURES, 'valid'));

interface Expectation {
  readonly rule: string;
  readonly location: string;
  readonly includes: string;
}

interface Overlay {
  readonly prepend?: Record<string, string>;
  readonly append?: Record<string, string>;
  readonly replace?: Record<string, [string, string][]>;
  readonly add?: Record<string, string>;
  readonly remove?: string[];
  readonly expect: Expectation[];
}

const INVALID = JSON.parse(readFileSync(join(FIXTURES, 'invalid.json'), 'utf8')) as Record<string, Overlay>;

function applyOverlay(overlay: Omit<Overlay, 'expect'>): Map<string, string> {
  const files = new Map(VALID);
  const existing = (path: string): string => {
    const content = files.get(path);
    assert.ok(content !== undefined, `fixture overlay targets missing file ${path}`);
    return content;
  };
  for (const [path, text] of Object.entries(overlay.prepend ?? {})) files.set(path, text + existing(path));
  for (const [path, text] of Object.entries(overlay.append ?? {})) files.set(path, existing(path) + text);
  for (const [path, pairs] of Object.entries(overlay.replace ?? {})) {
    let content = existing(path);
    for (const [from, to] of pairs) {
      assert.ok(content.includes(from), `fixture overlay text not found in ${path}: ${from}`);
      content = content.replace(from, to);
    }
    files.set(path, content);
  }
  for (const [path, text] of Object.entries(overlay.add ?? {})) files.set(path, text);
  for (const path of overlay.remove ?? []) {
    assert.ok(files.delete(path), `fixture overlay removes missing file ${path}`);
  }
  return files;
}

function materialize(files: ReadonlyMap<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'redact-arch-')));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe('tokenizer and module analysis', () => {
  test('ignores import-like text in comments, strings, templates, and regular expressions', () => {
    const info = analyzeModule([
      "// import a from 'node:fs'",
      "/* import('node:net'); require('x') */",
      "const s = 'import b from \"node:fs\"';",
      'const t = `export * from "./x.ts" ${"console.log"} ${`${"process"}`}`;',
      "const r = /['\"`]import\\(/g;",
      'const d = 4 / 2 / 1;',
    ].join('\n'));
    assert.deepEqual(info.imports, []);
    assert.deepEqual(info.loaders, []);
    assert.deepEqual(info.reexports, []);
    assert.deepEqual(info.references, []);
  });

  test('finds code inside template substitutions and decodes escaped identifiers', () => {
    const info = analyzeModule('const t = `a ${console.log("x")} b`;\n\\u0070rocess.exitCode = 1;\n');
    assert.deepEqual(info.references.map((reference) => `${reference.name}.${reference.member}@${reference.line}`), ['console.log@1', 'process.exitCode@2']);
  });

  test('distinguishes import type declarations from inline type modifiers', () => {
    const info = analyzeModule("import type { A } from './a.ts';\nimport { type B } from './b.ts';\nimport type from './c.ts';\n");
    assert.deepEqual(info.imports.map((record) => [record.specifier, record.typeOnly]), [['./a.ts', true], ['./b.ts', false], ['./c.ts', false]]);
  });

  test('ignores member and object-key names that match globals', () => {
    const info = analyzeModule('const o = { console: 1, process: 2 };\nconst v = o.console + o?.process;\n');
    assert.deepEqual(info.references, []);
  });

  test('extracts declared export signatures mechanically', () => {
    const info = analyzeModule('export function f(a: readonly X[], b?: Y): Z<W> {\n  return a;\n}\nexport type D =\n  (input: J) => J;\nexport interface I { x: number }\n');
    const [f, d, i] = info.exports;
    assert.deepEqual(f?.params, [{ type: 'readonly X[]', optional: false, rest: false }, { type: 'Y', optional: true, rest: false }]);
    assert.equal(f?.returnType, 'Z<W>');
    assert.equal(d?.typeText, '(input:J)=>J');
    assert.equal(i?.kind, 'interface');
  });

  test('rejects unterminated literals with a location', () => {
    assert.throws(() => tokenize("const s = 'open\n"), /unterminated string literal at 1:/);
    assert.throws(() => tokenize('const t = `open ${x'), /unterminated/);
  });
});

describe('architecture linter: valid fixture trees', () => {
  test('complete four-component tree passes A-01, A-03, and C-01..C-04', () => {
    assert.deepEqual(lintTree(memoryTree(VALID)).map(formatDiagnostic), []);
  });

  const stages: Record<string, string[]> = {
    'M-01 state (no components, no corpus)': ['redact.ts', 'benchmark/cases.ts', 'benchmark/score.ts', 'benchmark/run.ts', 'benchmark/cases/fixture-field.json', 'benchmark/cases/fixture-clean.json'],
    'M-02 state (Redactor, Cases, corpus)': ['benchmark/score.ts', 'benchmark/run.ts'],
    'pre-integration state (Scorer without runner)': ['benchmark/run.ts'],
  };
  for (const [name, remove] of Object.entries(stages)) {
    test(`partial tree passes before final integration: ${name}`, () => {
      assert.deepEqual(lintTree(memoryTree(applyOverlay({ remove }))).map(formatDiagnostic), []);
    });
  }
});

describe('architecture linter: invalid fixture trees', () => {
  for (const [name, overlay] of Object.entries(INVALID)) {
    test(`${name} is rejected with ${[...new Set(overlay.expect.map((item) => item.rule))].join(', ')}`, () => {
      const diagnostics = lintTree(memoryTree(applyOverlay(overlay)));
      const rules = new Set(overlay.expect.map((item) => item.rule));
      assert.ok(diagnostics.length > 0, `${name}: expected diagnostics`);
      for (const expected of overlay.expect) {
        const match = diagnostics.find((diagnostic) => diagnostic.rule === expected.rule &&
          diagnostic.location.startsWith(expected.location) && formatDiagnostic(diagnostic).includes(expected.includes));
        assert.ok(match, `${name}: expected ${expected.rule} at ${expected.location} including "${expected.includes}"; got:\n${diagnostics.map(formatDiagnostic).join('\n')}`);
      }
      for (const diagnostic of diagnostics) {
        assert.ok(rules.has(diagnostic.rule), `${name}: unexpected ${formatDiagnostic(diagnostic)}`);
        assert.ok(diagnostic.remediation.length > 0, `${name}: diagnostic lacks remediation`);
      }
    });
  }
});

describe('architecture entry point', () => {
  const run = (args: string[]): { status: number | null; output: string } => {
    const result = spawnSync(process.execPath, [join(ROOT, 'checks', 'architecture.ts'), ...args], { cwd: ROOT, encoding: 'utf8' });
    return { status: result.status, output: result.stdout + result.stderr };
  };

  test('exits zero for the valid fixture tree', () => {
    const result = run(['--root', join(FIXTURES, 'valid')]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /architecture: PASS/);
  });

  test('exits nonzero with rule, location, and remediation for an invalid tree', () => {
    const root = materialize(applyOverlay(INVALID['a01-redactor-imports-cases'] as Overlay));
    try {
      const result = run(['--root', root]);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /^A-01 redact\.ts:1:1: .+ Remediation: .+$/m);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('rejects unknown arguments', () => {
    assert.equal(run(['--demo-unknown']).status, 2);
  });
});
