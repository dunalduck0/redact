import { builtinModules } from 'node:module';
import { posix } from 'node:path';
import {
  COMPONENTS, CORPUS_DIR, EXECUTABLE_EXTENSIONS, RUNNER_AMBIENT, RUNNER_BUILTINS, RUNNER_PATH,
  componentAt, type Component, type ExpectedExport,
} from './components.ts';
import { location, type Diagnostic } from './diagnostic.ts';
import { analyzeModule, type ExportRecord, type ImportRecord, type ModuleInfo } from './source.ts';
import { TokenizeError } from './tokens.ts';
import type { SourceTree } from './tree.ts';

/** Paths outside the owned source scope: the checks harness itself and repository metadata. */
const OUT_OF_SCOPE = ['checks/', '.git/'];
const CORPUS_FILE = /^benchmark\/cases\/[^/]+\.json$/;
const BUILTINS = new Set(builtinModules);

function allowedEdgesText(component: Component): string {
  if (component.edges.length === 0) return `${component.name} may not import project modules`;
  return `${component.name} may import only ${component.edges
    .map((edge) => `${edge.typeOnly ? "'import type' from " : ''}'${relativeSpecifier(component.path, edge.to)}'`)
    .join(', ')}`;
}

function relativeSpecifier(from: string, to: string): string {
  const relative = posix.relative(posix.dirname(from), to);
  return relative.startsWith('.') ? relative : `./${relative}`;
}

function lintLayout(tree: SourceTree): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const path of tree.paths) {
    if (OUT_OF_SCOPE.some((prefix) => path.startsWith(prefix))) continue;
    if (path.endsWith('node_modules/')) {
      diagnostics.push({
        rule: 'A-01', location: path, message: 'third-party dependency directory is present.',
        remediation: 'Remove installed packages; the project has no third-party dependencies.',
      });
      continue;
    }
    if (componentAt(path)) continue;
    if (path.startsWith('benchmark/')) {
      if (CORPUS_FILE.test(path)) continue;
      diagnostics.push({
        rule: 'A-01', location: path,
        message: 'unexpected path in benchmark/; only cases.ts, score.ts, run.ts, and cases/*.json are allowed.',
        remediation: 'Move the code into its owning component file or store case data as benchmark/cases/<id>.json.',
      });
      continue;
    }
    if (EXECUTABLE_EXTENSIONS.some((extension) => path.endsWith(extension))) {
      diagnostics.push({
        rule: 'A-01', location: path,
        message: 'unexpected executable file outside the four component paths.',
        remediation: `Place library code in redact.ts or benchmark/{cases,score,run}.ts, or harness code under checks/.`,
      });
    }
  }
  return diagnostics;
}

function lintImport(component: Component, record: ImportRecord, present: ReadonlySet<string>): Diagnostic[] {
  const at = location(component.path, record.line, record.column);
  const spec = record.specifier;
  const isRunner = component.path === RUNNER_PATH;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    if (!spec.endsWith('.ts')) {
      return [{
        rule: 'A-01', location: at, message: `relative import '${spec}' must use an explicit '.ts' extension.`,
        remediation: allowedEdgesText(component),
      }];
    }
    const target = posix.normalize(posix.join(posix.dirname(component.path), spec));
    const edge = component.edges.find((candidate) => candidate.to === target);
    if (!edge) {
      const what = componentAt(target) ? `forbidden dependency on ${componentAt(target)?.name}` : `import of non-component path '${target}'`;
      return [{ rule: 'A-01', location: at, message: `${what}.`, remediation: allowedEdgesText(component) }];
    }
    if (!present.has(target)) {
      return [{
        rule: 'A-01', location: at, message: `import '${spec}' does not resolve to an existing file.`,
        remediation: `Deliver ${target} or remove the import.`,
      }];
    }
    if (edge.typeOnly && !record.typeOnly) {
      return [{
        rule: 'A-01', location: at,
        message: `${component.name} may depend on '${spec}' for types only; this import loads the module at runtime.`,
        remediation: `Use an 'import type { ... } from '${spec}'' declaration (inline 'type' modifiers still load the module).`,
      }];
    }
    return [];
  }
  if (spec.startsWith('node:') || BUILTINS.has(spec)) {
    if (!isRunner) {
      if (record.typeOnly) return [];
      return [{
        rule: 'A-03', location: at, message: `${component.name} must not import built-in module '${spec}'.`,
        remediation: `${component.name} is pure: remove the import; only BenchmarkRunner performs I/O.`,
      }];
    }
    const allowedText = `BenchmarkRunner may import only named read operations from 'node:fs' (${[...(RUNNER_BUILTINS.get('node:fs') as ReadonlySet<string>)].join(', ')}), 'node:path', and 'node:url'.`;
    if (record.typeOnly) return [];
    if (!spec.startsWith('node:')) {
      return [{ rule: 'A-03', location: at, message: `built-in '${spec}' must use the 'node:' prefix.`, remediation: allowedText }];
    }
    const allowed = RUNNER_BUILTINS.get(spec);
    if (allowed === undefined) {
      return [{ rule: 'A-03', location: at, message: `BenchmarkRunner must not import '${spec}'.`, remediation: allowedText }];
    }
    if (allowed !== 'any') {
      if (record.defaultName || record.namespaceName || record.sideEffectOnly) {
        return [{
          rule: 'A-03', location: at, message: `default, namespace, or side-effect import of '${spec}' exposes forbidden operations.`,
          remediation: allowedText,
        }];
      }
      const forbidden = record.named.filter((specifier) => !specifier.typeOnly && !allowed.has(specifier.imported));
      if (forbidden.length > 0) {
        return [{
          rule: 'A-03', location: at,
          message: `BenchmarkRunner must not use '${forbidden.map((specifier) => specifier.imported).join("', '")}' from '${spec}'.`,
          remediation: allowedText,
        }];
      }
    }
    return [];
  }
  return [{
    rule: 'A-01', location: at, message: `third-party or unsupported module specifier '${spec}'.`,
    remediation: `${allowedEdgesText(component)}; third-party, absolute, URL, and package subpath imports are not allowed.`,
  }];
}

function lintEffects(component: Component, info: ModuleInfo): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const isRunner = component.path === RUNNER_PATH;
  for (const reference of info.references) {
    const allowed = isRunner ? RUNNER_AMBIENT.get(reference.name) : undefined;
    if (allowed && reference.member !== null && allowed.has(reference.member)) continue;
    const used = reference.member === null ? reference.name : `${reference.name}.${reference.member}`;
    diagnostics.push({
      rule: 'A-03', location: location(component.path, reference.line, reference.column),
      message: `${component.name} must not use ambient '${used}'.`,
      remediation: isRunner
        ? 'BenchmarkRunner may only read case files, write its report and diagnostics via process.stdout/process.stderr/console.log/console.error, read process.argv to detect its direct entry, and set the exit code.'
        : `${component.name} is pure: remove console, process, network, timer, and global access; return values instead.`,
    });
  }
  if (!isRunner) {
    for (const meta of info.importMeta) {
      diagnostics.push({
        rule: 'A-03', location: location(component.path, meta.line, meta.column),
        message: `${component.name} must not use import.meta.`,
        remediation: 'Only BenchmarkRunner may locate case files through its module URL.',
      });
    }
  }
  return diagnostics;
}

function describeExport(record: ExportRecord): string {
  if (record.params === null) return record.kind;
  return `${record.kind} (${record.params.map((param) => param.type ?? '<untyped>').join(', ')}): ${record.returnType ?? '<undeclared>'}`;
}

function lintContract(component: Component, info: ModuleInfo, firstLine: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const expected of component.exports) {
    const found = info.exports.filter((record) => record.name === expected.name);
    const signature = expectedSignature(expected);
    if (found.length === 0) {
      diagnostics.push({
        rule: component.contract, location: firstLine,
        message: `${component.name} is missing required export '${expected.name}'.`,
        remediation: `Declare ${signature}.`,
      });
      continue;
    }
    const record = found[0] as ExportRecord;
    const at = location(component.path, record.line, record.column);
    const problem = exportProblem(expected, found);
    if (problem !== null) {
      diagnostics.push({
        rule: component.contract, location: at,
        message: `export '${expected.name}' is incompatible: ${problem} (found ${describeExport(record)}).`,
        remediation: `Declare ${signature}.`,
      });
    }
  }
  return diagnostics;
}

function expectedSignature(expected: ExpectedExport): string {
  if (expected.kind === 'class') return `'export class ${expected.name}'`;
  if (expected.kind === 'type') {
    return expected.typeText
      ? `'export type ${expected.name} = ${expected.typeText[0]}'`
      : `'export type ${expected.name} = ...' or 'export interface ${expected.name} { ... }'`;
  }
  const params = (expected.params ?? []).map((accepted, index, all) =>
    `p${index}${expected.optionalLast && index === all.length - 1 ? '?' : ''}: ${accepted[0]}`).join(', ');
  const form = expected.optionalLast ? 'unary and options overloads followed by one implementation' : 'single declaration';
  return `'export function ${expected.name}(${params}): ${(expected.returns ?? [])[0]}' (synchronous, non-generic, ${form})`;
}

function exportProblem(expected: ExpectedExport, found: readonly ExportRecord[]): string | null {
  if (expected.optionalLast) {
    if (found.length !== 3) return 'expected unary and options overloads followed by one implementation';
    const unary = { ...expected, params: expected.params?.slice(0, 1), optionalLast: false };
    return declarationProblem(unary, found[0], true) ?? declarationProblem(expected, found[1], true) ??
      declarationProblem(expected, found[2], false);
  }
  if (found.length > 1) return 'declared more than once (overloads are not allowed)';
  return declarationProblem(expected, found[0], false);
}

function declarationProblem(expected: ExpectedExport, record: ExportRecord, overload: boolean): string | null {
  if (expected.kind === 'class') return record.kind === 'class' ? null : 'expected a class';
  if (expected.kind === 'type') {
    if (record.kind !== 'type' && record.kind !== 'interface') return 'expected a type alias or interface';
    if (record.typeParameters) return 'expected no type parameters';
    if (expected.typeText) {
      if (record.kind !== 'type' || !expected.typeText.includes(record.typeText ?? '')) {
        return `expected type ${expected.typeText.join(' or ')}`;
      }
    }
    return null;
  }
  if (record.kind !== 'function') return `expected a synchronous 'export function' declaration, found ${record.kind}`;
  if (record.bodiless !== overload) return overload ? 'expected an overload without a body' : 'expected a single implementation with a body';
  if (record.typeParameters) return 'expected no type parameters';
  const params = record.params ?? [];
  const accepted = expected.params ?? [];
  if (params.length !== accepted.length) return `expected ${accepted.length} parameter(s), found ${params.length}`;
  for (const [index, param] of params.entries()) {
    const optional = expected.optionalLast === true && index === accepted.length - 1;
    if (param.rest || param.optional !== optional) {
      return `parameter ${index + 1} must be ${optional ? 'optional' : 'required'} and not a rest parameter`;
    }
    if (param.type === null || !(accepted[index] as readonly string[]).includes(param.type)) {
      return `parameter ${index + 1} must be typed ${(accepted[index] as readonly string[]).join(' or ')}`;
    }
  }
  if (record.returnType === null || !(expected.returns ?? []).includes(record.returnType)) {
    return `return type must be ${(expected.returns ?? []).join(' or ')}`;
  }
  return null;
}

/** Lints layout (A-01), dependencies and loading (A-01), side effects (A-03), and live contracts (C-01..C-04). */
export function lintTree(tree: SourceTree): Diagnostic[] {
  const diagnostics = lintLayout(tree);
  const present = new Set(COMPONENTS.filter((component) => tree.paths.includes(component.path)).map((component) => component.path));
  if (present.has(RUNNER_PATH)) {
    for (const component of COMPONENTS) {
      if (present.has(component.path)) continue;
      diagnostics.push({
        rule: component.contract, location: component.path,
        message: `${component.name} is required at final integration (BenchmarkRunner is present) but is missing.`,
        remediation: `Deliver ${component.path} (owned by ${component.milestone}) before ${RUNNER_PATH}.`,
      });
    }
    if (!tree.paths.some((path) => CORPUS_FILE.test(path))) {
      diagnostics.push({
        rule: 'A-04', location: `${CORPUS_DIR}/`,
        message: 'the checked-in corpus is required at final integration but has no case files.',
        remediation: `Add independently authored ${CORPUS_DIR}/<id>.json cases (owned by M-02).`,
      });
    }
  }
  for (const component of COMPONENTS) {
    if (!present.has(component.path)) continue;
    let info: ModuleInfo;
    try {
      info = analyzeModule(tree.read(component.path));
    } catch (error) {
      const at = error instanceof TokenizeError ? location(component.path, error.line, error.column) : component.path;
      diagnostics.push({
        rule: 'A-01', location: at, message: `source cannot be analyzed: ${(error as Error).message}.`,
        remediation: 'Use plain, erasable TypeScript syntax.',
      });
      continue;
    }
    for (const item of info.unsupported) {
      diagnostics.push({
        rule: 'A-01', location: location(component.path, item.line, item.column),
        message: `${item.form}.`, remediation: 'Use static import declarations and inline export declarations.',
      });
    }
    for (const item of info.loaders) {
      diagnostics.push({
        rule: 'A-01', location: location(component.path, item.line, item.column),
        message: `unsupported dynamic loading or evaluation (${item.form}).`,
        remediation: `Use static 'import' declarations along allowed edges only; ${allowedEdgesText(component)}.`,
      });
    }
    for (const item of info.reexports) {
      diagnostics.push({
        rule: 'A-01', location: location(component.path, item.line, item.column),
        message: `re-export is not allowed (${item.form}).`,
        remediation: 'Import from the owning component directly instead of re-exporting it.',
      });
    }
    for (const record of info.imports) diagnostics.push(...lintImport(component, record, present));
    diagnostics.push(...lintEffects(component, info));
    diagnostics.push(...lintContract(component, info, location(component.path, 1, 1)));
  }
  return diagnostics;
}
