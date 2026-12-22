import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInventory, EMPTY_INVENTORY, evaluateRun, type CorpusFile, type Inventory, type RunResult } from './a04.ts';
import { COMPONENTS, CORPUS_DIR, RUNNER_PATH } from './components.ts';
import { formatDiagnostic, location, type Diagnostic } from './diagnostic.ts';
import { analyzeModule } from './source.ts';

/** Harness suites that must exist from M-01 onward. */
export const HARNESS_SUITES = ['checks/architecture.test.ts', 'checks/boundaries.test.ts'];

export interface LiveSuite {
  readonly path: string;
  readonly component: string;
  readonly contract: string;
  readonly milestone: string;
  /** Shared harness module the suite must import, if any. */
  readonly requiresImport?: { readonly path: string; readonly rule: string };
}

/** Named live suites; each is registered automatically when its file arrives. */
export const LIVE_SUITES: readonly LiveSuite[] = [
  { path: 'checks/redactor.test.ts', component: 'redact.ts', contract: 'C-01', milestone: 'M-02' },
  { path: 'checks/cases.test.ts', component: 'benchmark/cases.ts', contract: 'C-02', milestone: 'M-02' },
  { path: 'checks/score.test.ts', component: 'benchmark/score.ts', contract: 'C-03', milestone: 'M-03' },
  {
    path: 'checks/run.test.ts', component: 'benchmark/run.ts', contract: 'C-04', milestone: 'M-03',
    requiresImport: { path: 'checks/lib/a02.ts', rule: 'A-02' },
  },
];

export const WORKFLOW_PATH = '.github/workflows/gate.yml';
const SUITE_TIMEOUT_MS = 10 * 60 * 1000;
const ARCHITECTURE_SCRIPT = fileURLToPath(new URL('../architecture.ts', import.meta.url));

export interface SuitePlan {
  readonly run: readonly string[];
  readonly pending: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Registers every present `checks/*.test.ts` file. Fails closed when a harness suite
 * is missing, a delivered component lacks its live suite, final integration
 * (BenchmarkRunner present) lacks any live suite, or a suite skips its shared harness.
 */
export function planSuites(exists: (path: string) => boolean, testFiles: readonly string[], read: (path: string) => string): SuitePlan {
  const diagnostics: Diagnostic[] = [];
  const pending: string[] = [];
  const finalIntegration = exists(RUNNER_PATH);
  for (const path of HARNESS_SUITES) {
    if (!exists(path)) {
      diagnostics.push({ rule: 'A-04', location: path, message: 'required harness suite is missing.', remediation: `Restore ${path} (owned by M-01).` });
    }
  }
  for (const suite of LIVE_SUITES) {
    if (exists(suite.path)) {
      if (suite.requiresImport) {
        const required = suite.requiresImport;
        let imports: readonly string[] = [];
        try {
          imports = analyzeModule(read(suite.path)).imports.map((record) => posix.join('checks', record.specifier));
        } catch {
          imports = [];
        }
        if (!imports.includes(required.path)) {
          diagnostics.push({
            rule: required.rule, location: suite.path, message: `live suite does not import the shared ${required.rule} boundary suite '${required.path}'.`,
            remediation: `Import and run the shared suite from '${required.path}' against the live component.`,
          });
        }
      }
      continue;
    }
    if (exists(suite.component) || finalIntegration) {
      diagnostics.push({
        rule: suite.contract, location: suite.path,
        message: finalIntegration
          ? `live suite is required at final integration but is missing.`
          : `${suite.component} is delivered but its live suite is missing.`,
        remediation: `Add ${suite.path} (owned by ${suite.milestone}).`,
      });
    } else {
      pending.push(`${suite.path} (awaits ${suite.component}, ${suite.milestone})`);
    }
  }
  const run = [...testFiles].sort();
  return { run, pending, diagnostics };
}

interface TapSummary {
  readonly tests: number;
  readonly pass: number;
  readonly fail: number;
  readonly cancelled: number;
  readonly skipped: number;
  readonly todo: number;
}

export function parseTapSummary(output: string): TapSummary | null {
  const read = (name: string): number | null => {
    const match = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(output);
    return match ? Number(match[1]) : null;
  };
  const values = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map(read);
  if (values.some((value) => value === null)) return null;
  const [tests, pass, fail, cancelled, skipped, todo] = values as number[];
  return { tests, pass, fail, cancelled, skipped, todo } as TapSummary;
}

function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runNode(root: string, args: readonly string[]): RunResult {
  const result = spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', env: childEnv(), timeout: SUITE_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024, windowsHide: true,
  });
  return {
    exitCode: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? result.error.message : null,
  };
}

function git(root: string, args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return { ok: result.status === 0 && !result.error, stdout: result.stdout ?? '', stderr: (result.stderr ?? '') + (result.error?.message ?? '') };
}

const REVISION = /^[A-Za-z0-9][A-Za-z0-9._/~^@{}-]*$/;

/** Reads the corpus at a git revision; a revision without a corpus yields no files. */
export function readBaseCorpus(root: string, revision: string): { files: CorpusFile[] | null; diagnostics: Diagnostic[] } {
  const fix = 'Supply a base revision that exists in the checkout (CI: fetch full history and pass the PR base SHA).';
  if (!REVISION.test(revision)) {
    return { files: null, diagnostics: [{ rule: 'A-04', location: 'base', message: `unresolvable base: '${revision}' is not a valid revision name.`, remediation: fix }] };
  }
  const resolved = git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${revision}^{commit}`]);
  if (!resolved.ok) {
    return { files: null, diagnostics: [{ rule: 'A-04', location: 'base', message: `unresolvable base: '${revision}' does not resolve to a commit.`, remediation: fix }] };
  }
  const sha = resolved.stdout.trim();
  const listing = git(root, ['ls-tree', '-z', sha, '--', `${CORPUS_DIR}/`]);
  if (!listing.ok) {
    return { files: null, diagnostics: [{ rule: 'A-04', location: `base ${sha}`, message: `unresolvable base: cannot list ${CORPUS_DIR}/ (${listing.stderr.trim()}).`, remediation: fix }] };
  }
  const files: CorpusFile[] = [];
  for (const entry of listing.stdout.split('\0').filter(Boolean)) {
    const [meta, path] = entry.split('\t') as [string, string];
    const [, type, object] = meta.split(' ') as [string, string, string];
    if (type !== 'blob' || !/^benchmark\/cases\/[^/]+\.json$/.test(path)) continue;
    const blob = git(root, ['cat-file', 'blob', object]);
    if (!blob.ok) {
      return { files: null, diagnostics: [{ rule: 'A-04', location: `base ${sha}:${path}`, message: 'unresolvable base: cannot read corpus file.', remediation: fix }] };
    }
    files.push({ path: `${path} @ base`, text: blob.stdout });
  }
  return { files, diagnostics: [] };
}

export function readHeadCorpus(root: string): CorpusFile[] {
  const directory = join(root, CORPUS_DIR);
  if (!existsSync(directory) || !statSync(directory).isDirectory()) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ path: `${CORPUS_DIR}/${name}`, text: readFileSync(join(directory, name), 'utf8') }));
}

/** Text checks that the required PR gate runs on every PR with no path filters or opt-outs. */
export function checkWorkflow(text: string | null): Diagnostic[] {
  const remediation = `Define ${WORKFLOW_PATH} to run 'node checks/gate.ts --base <PR base SHA>' on every pull_request with full history and no filters, conditions, or continue-on-error.`;
  if (text === null) return [{ rule: 'A-04', location: WORKFLOW_PATH, message: 'required PR gate definition is missing.', remediation }];
  const diagnostics: Diagnostic[] = [];
  const lines = text.split(/\r?\n/);
  const expectLine = (pattern: RegExp, what: string): void => {
    if (!lines.some((line) => pattern.test(line))) diagnostics.push({ rule: 'A-04', location: WORKFLOW_PATH, message: `missing ${what}.`, remediation });
  };
  expectLine(/^\s{2}pull_request:\s*$/, "an unfiltered 'pull_request:' trigger");
  expectLine(/^\s*fetch-depth:\s*0\s*$/, "'fetch-depth: 0' so the PR base resolves");
  expectLine(/^\s*run:\s*node checks\/gate\.ts --base "\$\{\{ github\.event\.pull_request\.base\.sha \}\}"\s*$/, "the step 'run: node checks/gate.ts --base \"${{ github.event.pull_request.base.sha }}\"'");
  lines.forEach((line, index) => {
    if (/^\s*(paths|paths-ignore|branches|branches-ignore|types|tags|if|continue-on-error):/.test(line)) {
      diagnostics.push({
        rule: 'A-04', location: location(WORKFLOW_PATH, index + 1),
        message: `forbidden filter, condition, or opt-out '${line.trim()}'.`, remediation,
      });
    }
  });
  return diagnostics;
}

export interface GateOptions {
  readonly root: string;
  /** Base revision; null means none was supplied. */
  readonly base: string | null;
  readonly baseRequired: boolean;
  readonly write: (line: string) => void;
}

interface StageResult {
  readonly name: string;
  readonly ok: boolean;
}

export function supportedRuntime(version: string): boolean {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number) as [number, number];
  return (major === 22 && minor >= 18) || major >= 24;
}

/** Runs every gate stage; returns the process exit code (0 only if all stages pass). */
export function runGate(options: GateOptions): number {
  const { root, write } = options;
  const results: StageResult[] = [];
  const exists = (path: string): boolean => existsSync(join(root, path));
  const report = (name: string, diagnostics: readonly Diagnostic[], detail = ''): void => {
    const ok = diagnostics.length === 0;
    results.push({ name, ok });
    write(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
    for (const diagnostic of diagnostics) write(`  ${formatDiagnostic(diagnostic)}`);
  };

  write(`redact gate — root ${root}`);
  write(`base: ${options.base ?? '(none supplied)'}`);

  report('runtime', supportedRuntime(process.version) ? [] : [{
    rule: 'A-04', location: 'node', message: `unsupported Node.js ${process.version}.`, remediation: 'Use Node.js 22.18+ on the 22.x line or 24+ (not 23.x).',
  }], `Node.js ${process.version}`);

  report('pr-gate-definition', checkWorkflow(exists(WORKFLOW_PATH) ? readFileSync(join(root, WORKFLOW_PATH), 'utf8') : null), WORKFLOW_PATH);

  const architecture = runNode(root, [ARCHITECTURE_SCRIPT, '--root', root]);
  const architectureOk = architecture.error === null && architecture.exitCode === 0;
  report('architecture', architectureOk ? [] : [{
    rule: 'A-01', location: 'checks/architecture.ts', message: `architecture check failed (exit ${architecture.exitCode ?? architecture.signal ?? architecture.error}).`,
    remediation: 'Fix the diagnostics printed below.',
  }], 'node checks/architecture.ts');
  if (!architectureOk) for (const line of (architecture.stderr + architecture.stdout).trimEnd().split('\n')) write(`    ${line}`);

  const checksDirectory = join(root, 'checks');
  const testFiles = existsSync(checksDirectory)
    ? readdirSync(checksDirectory).filter((name) => name.endsWith('.test.ts')).map((name) => `checks/${name}`)
    : [];
  const plan = planSuites(exists, testFiles, (path) => readFileSync(join(root, path), 'utf8'));
  report('suite-registry', plan.diagnostics, `${plan.run.length} registered, ${plan.pending.length} pending`);
  for (const pending of plan.pending) write(`  pending: ${pending}`);
  for (const suite of plan.run) {
    const result = runNode(root, ['--test', '--test-reporter=tap', suite]);
    const summary = parseTapSummary(result.stdout);
    const problems: string[] = [];
    if (result.error !== null) problems.push(result.error);
    if (result.exitCode !== 0) problems.push(`exit ${result.exitCode ?? result.signal}`);
    if (summary === null) problems.push('no test summary');
    else {
      if (summary.tests === 0) problems.push('no tests');
      if (summary.fail > 0) problems.push(`${summary.fail} failed`);
      if (summary.cancelled > 0) problems.push(`${summary.cancelled} cancelled`);
      if (summary.skipped > 0) problems.push(`${summary.skipped} skipped`);
      if (summary.todo > 0) problems.push(`${summary.todo} todo`);
    }
    const rule = LIVE_SUITES.find((suiteInfo) => suiteInfo.path === suite)?.contract ?? 'A-04';
    report(`suite ${suite}`, problems.length === 0 ? [] : [{
      rule, location: suite, message: `suite failed: ${problems.join(', ')}.`, remediation: `Run 'node --test ${suite}' and fix the failures; skipped or todo tests are not allowed.`,
    }], summary ? `${summary.pass}/${summary.tests} passed` : 'no summary');
    if (problems.length > 0) {
      const lines = (result.stdout + result.stderr).trimEnd().split('\n');
      for (const line of lines.filter((text) => /^\s*not ok|^#|Error|error:/.test(text)).slice(0, 80)) write(`    ${line}`);
    }
  }

  write('benchmark stage: node benchmark/run.ts (default Redactor, full checked-in corpus)');
  report('benchmark', benchmarkStage(options, exists), 'A-04 required full benchmark');

  const failed = results.filter((result) => !result.ok).map((result) => result.name);
  write(failed.length === 0 ? 'gate: PASS' : `gate: FAIL (${failed.length} stage${failed.length === 1 ? '' : 's'} failed: ${failed.join(', ')})`);
  return failed.length === 0 ? 0 : 1;
}

function benchmarkStage(options: GateOptions, exists: (path: string) => boolean): Diagnostic[] {
  const { root } = options;
  const diagnostics: Diagnostic[] = [];
  let base: Inventory | null = null;
  if (options.base === null) {
    if (options.baseRequired) {
      diagnostics.push({
        rule: 'A-04', location: 'base', message: 'unresolvable base: automated PR mode requires the PR base revision.',
        remediation: "Pass '--base <PR base SHA>' (the workflow passes github.event.pull_request.base.sha).",
      });
    } else {
      base = EMPTY_INVENTORY;
    }
  } else {
    const corpus = readBaseCorpus(root, options.base);
    diagnostics.push(...corpus.diagnostics);
    if (corpus.files !== null) {
      const built = buildInventory(corpus.files, 'base');
      diagnostics.push(...built.diagnostics);
      base = built.inventory;
    }
  }
  const missing: string[] = [];
  if (!exists(RUNNER_PATH)) missing.push(`runner ${RUNNER_PATH} (C-04, ${COMPONENTS[3]?.milestone})`);
  const headFiles = readHeadCorpus(root);
  if (headFiles.length === 0) missing.push(`corpus ${CORPUS_DIR}/*.json (M-02)`);
  if (missing.length > 0) {
    diagnostics.push({
      rule: 'A-04', location: missing.length === 2 ? `${RUNNER_PATH}, ${CORPUS_DIR}/` : missing[0]?.startsWith('runner') ? RUNNER_PATH : `${CORPUS_DIR}/`,
      message: `required full benchmark cannot run: missing ${missing.join(' and ')}. The gate fails closed until it runs.`,
      remediation: 'Deliver the checked-in corpus (M-02) and BenchmarkRunner (M-03); no path filter or opt-out bypasses this stage.',
    });
  }
  if (diagnostics.length > 0 || base === null) return diagnostics;
  const head = buildInventory(headFiles, 'head');
  if (head.diagnostics.length > 0) return head.diagnostics;
  const run = runNode(root, [RUNNER_PATH]);
  if (run.exitCode !== 0 && run.stderr.trim() !== '') {
    for (const line of run.stderr.trimEnd().split('\n').slice(0, 40)) options.write(`    runner: ${line}`);
  }
  return evaluateRun({ base, head: head.inventory, run });
}
