/**
 * The component graph from docs/design-docs/design.md (C-01..C-04, A-01..A-03),
 * expressed as data shared by the architecture linter and the gate.
 */
export interface Edge {
  readonly to: string;
  readonly typeOnly: boolean;
}

export interface ExpectedExport {
  readonly name: string;
  readonly kind: 'function' | 'type' | 'class';
  /** Accepted normalized type spellings per parameter (functions only). */
  readonly params?: readonly (readonly string[])[];
  readonly optionalLast?: boolean;
  /** Accepted normalized return types (functions only). */
  readonly returns?: readonly string[];
  /** Accepted normalized type alias bodies (types only); absent means any body. */
  readonly typeText?: readonly string[];
}

export interface Component {
  readonly contract: string;
  readonly name: string;
  readonly path: string;
  readonly milestone: string;
  readonly edges: readonly Edge[];
  readonly exports: readonly ExpectedExport[];
}

const READONLY_CASES = ['readonly Case[]', 'ReadonlyArray<Case>'];

export const COMPONENTS: readonly Component[] = [
  {
    contract: 'C-01', name: 'Redactor', path: 'redact.ts', milestone: 'M-02', edges: [],
    exports: [
      { name: 'JsonValue', kind: 'type' },
      { name: 'RedactTextOptions', kind: 'type' },
      { name: 'RedactJSONOptions', kind: 'type' },
      { name: 'RedactionLimitError', kind: 'class' },
      { name: 'redactText', kind: 'function', params: [['string'], ['RedactTextOptions']], optionalLast: true, returns: ['string'] },
      { name: 'redactJSON', kind: 'function', params: [['JsonValue'], ['RedactJSONOptions']], optionalLast: true, returns: ['JsonValue'] },
    ],
  },
  {
    contract: 'C-02', name: 'Cases', path: 'benchmark/cases.ts', milestone: 'M-02', edges: [],
    exports: [
      { name: 'Case', kind: 'type' },
      { name: 'Target', kind: 'type' },
      { name: 'parseCases', kind: 'function', params: [['unknown']], returns: READONLY_CASES },
      { name: 'assertJson', kind: 'function', params: [['unknown']], returns: ['void'] },
    ],
  },
  {
    contract: 'C-03', name: 'Scorer', path: 'benchmark/score.ts', milestone: 'M-03',
    edges: [{ to: 'benchmark/cases.ts', typeOnly: true }],
    exports: [
      { name: 'Observation', kind: 'type' },
      { name: 'Report', kind: 'type' },
      {
        name: 'scoreCases', kind: 'function',
        params: [['readonly Observation[]', 'ReadonlyArray<Observation>']], returns: ['Report'],
      },
    ],
  },
  {
    contract: 'C-04', name: 'BenchmarkRunner', path: 'benchmark/run.ts', milestone: 'M-03',
    edges: [
      { to: 'redact.ts', typeOnly: false },
      { to: 'benchmark/cases.ts', typeOnly: false },
      { to: 'benchmark/score.ts', typeOnly: false },
    ],
    exports: [
      {
        name: 'Detector', kind: 'type',
        typeText: [
          '(input:Parameters<typeof redactJSON>[0])=>ReturnType<typeof redactJSON>',
          '(input:JsonValue)=>JsonValue',
        ],
      },
      { name: 'runBenchmark', kind: 'function', params: [READONLY_CASES, ['Detector']], returns: ['Report'] },
    ],
  },
];

export const RUNNER_PATH = 'benchmark/run.ts';
export const CORPUS_DIR = 'benchmark/cases';

/** A-03: the only built-ins BenchmarkRunner may import, and the permitted named bindings. */
export const RUNNER_BUILTINS: ReadonlyMap<string, ReadonlySet<string> | 'any'> = new Map<string, ReadonlySet<string> | 'any'>([
  ['node:fs', new Set(['readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'existsSync', 'realpathSync'])],
  ['node:path', 'any'],
  ['node:url', new Set(['fileURLToPath', 'pathToFileURL', 'URL'])],
]);

/** A-03: the only ambient operations BenchmarkRunner may use (stdout/stderr reporting, exit code, entry detection). */
export const RUNNER_AMBIENT: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['process', new Set(['argv', 'stdout', 'stderr', 'exitCode', 'exit'])],
  ['console', new Set(['log', 'error'])],
]);

export const EXECUTABLE_EXTENSIONS = ['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.node', '.wasm'];

export function componentAt(path: string): Component | undefined {
  return COMPONENTS.find((component) => component.path === path);
}
