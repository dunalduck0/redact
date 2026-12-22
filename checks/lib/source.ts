import { tokenize, type Token } from './tokens.ts';

/**
 * Token-level module analysis: static imports (with type-only status),
 * declared exports and their signatures, re-exports, unsupported loading
 * forms, and free references to ambient globals.
 */
export interface ImportSpecifier {
  readonly imported: string;
  readonly local: string;
  readonly typeOnly: boolean;
}

export interface ImportRecord {
  readonly specifier: string;
  readonly line: number;
  readonly column: number;
  /** Only `import type` declarations are erased; inline `type` modifiers still load the module. */
  readonly typeOnly: boolean;
  readonly sideEffectOnly: boolean;
  readonly defaultName: string | null;
  readonly namespaceName: string | null;
  readonly named: readonly ImportSpecifier[];
}

export type ExportKind =
  | 'function' | 'async-function' | 'generator' | 'declare' | 'type' | 'interface'
  | 'const' | 'let' | 'var' | 'class' | 'enum' | 'namespace' | 'default' | 'list';

export interface Param {
  readonly type: string | null;
  readonly optional: boolean;
  readonly rest: boolean;
}

export interface ExportRecord {
  readonly name: string;
  readonly kind: ExportKind;
  readonly line: number;
  readonly column: number;
  readonly params: readonly Param[] | null;
  readonly returnType: string | null;
  readonly typeParameters: boolean;
  /** Function declared without a body (overload or ambient). */
  readonly bodiless: boolean;
  readonly typeText: string | null;
  readonly local: string | null;
}

export interface Construct {
  readonly form: string;
  readonly line: number;
  readonly column: number;
}

export interface Reference {
  readonly name: string;
  readonly member: string | null;
  readonly line: number;
  readonly column: number;
}

export interface ModuleInfo {
  readonly imports: readonly ImportRecord[];
  readonly exports: readonly ExportRecord[];
  readonly reexports: readonly Construct[];
  readonly loaders: readonly Construct[];
  readonly unsupported: readonly Construct[];
  readonly references: readonly Reference[];
  readonly importMeta: readonly Construct[];
}

/** Ambient globals whose use is an effect, environment access, or code loading. */
export const AMBIENT_GLOBALS = new Set([
  'process', 'console', 'globalThis', 'global', 'fetch', 'XMLHttpRequest', 'WebSocket',
  'EventSource', 'navigator', 'Deno', 'Bun', 'Worker', 'SharedWorker', 'setTimeout',
  'setInterval', 'setImmediate', 'queueMicrotask', 'module', 'exports', '__dirname',
  '__filename', 'importScripts', 'WebAssembly',
]);
/** Globals that load or evaluate code. */
export const LOADER_GLOBALS = new Set(['require', 'eval', 'Function']);

const STATEMENT_KEYWORDS = new Set([
  'export', 'import', 'function', 'const', 'let', 'var', 'class', 'interface', 'type', 'declare', 'enum',
]);
const OPENERS = new Set(['(', '[', '{', '<']);
const CLOSERS = new Set([')', ']', '}', '>']);

function isPunct(token: Token | undefined, value: string): boolean {
  return token !== undefined && token.kind === 'punct' && token.value === value;
}

function isIdent(token: Token | undefined, value?: string): boolean {
  return token !== undefined && token.kind === 'ident' && (value === undefined || token.value === value);
}

/** Whitespace-insensitive rendering of a token run, used for mechanical type comparison. */
export function normalizeTokens(tokens: readonly Token[]): string {
  let out = '';
  let previousWord = false;
  for (const token of tokens) {
    const word = token.kind === 'ident' || token.kind === 'number';
    if (word && previousWord) out += ' ';
    out += token.kind === 'string' ? JSON.stringify(token.value) : token.value;
    previousWord = word;
  }
  return out;
}

function matching(tokens: readonly Token[], open: number, openValue: string, closeValue: string): number {
  let depth = 0;
  for (let k = open; k < tokens.length; k += 1) {
    if (isPunct(tokens[k], openValue)) depth += 1;
    else if (isPunct(tokens[k], closeValue)) {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  return tokens.length - 1;
}

function splitTopLevel(tokens: readonly Token[]): Token[][] {
  const groups: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'punct' && OPENERS.has(token.value)) depth += 1;
    else if (token.kind === 'punct' && CLOSERS.has(token.value)) depth -= 1;
    if (depth === 0 && isPunct(token, ',')) groups.push([]);
    else (groups.at(-1) as Token[]).push(token);
  }
  return groups.filter((group) => group.length > 0);
}

function parseParam(group: readonly Token[]): Param {
  let depth = 0;
  let colon = -1;
  let hasDefault = false;
  let questionInName = false;
  group.forEach((token, index) => {
    if (token.kind === 'punct' && OPENERS.has(token.value)) depth += 1;
    else if (token.kind === 'punct' && CLOSERS.has(token.value)) depth -= 1;
    else if (depth === 0 && isPunct(token, ':') && colon < 0) colon = index;
    else if (depth === 0 && isPunct(token, '=')) hasDefault = true;
    else if (depth === 0 && colon < 0 && isPunct(token, '?')) questionInName = true;
  });
  const rest = isPunct(group[0], '...');
  if (colon < 0) return { type: null, optional: hasDefault || questionInName, rest };
  let end = group.length;
  depth = 0;
  for (let k = colon + 1; k < group.length; k += 1) {
    const token = group[k] as Token;
    if (token.kind === 'punct' && OPENERS.has(token.value)) depth += 1;
    else if (token.kind === 'punct' && CLOSERS.has(token.value)) depth -= 1;
    else if (depth === 0 && isPunct(token, '=')) {
      end = k;
      break;
    }
  }
  return { type: normalizeTokens(group.slice(colon + 1, end)), optional: hasDefault || questionInName, rest };
}

export function analyzeModule(source: string): ModuleInfo {
  const t = tokenize(source);
  const imports: ImportRecord[] = [];
  const exports: ExportRecord[] = [];
  const reexports: Construct[] = [];
  const loaders: Construct[] = [];
  const unsupported: Construct[] = [];
  const references: Reference[] = [];
  const importMeta: Construct[] = [];
  const listedLocals: { local: string; token: Token }[] = [];
  const construct = (form: string, token: Token): Construct => ({ form, line: token.line, column: token.column });

  const skipAttributes = (j: number): number => {
    if ((isIdent(t[j], 'with') || isIdent(t[j], 'assert')) && isPunct(t[j + 1], '{')) {
      return matching(t, j + 1, '{', '}') + 1;
    }
    return j;
  };

  const parseSpecifiers = (open: number): { specifiers: ImportSpecifier[]; close: number } => {
    const close = matching(t, open, '{', '}');
    const specifiers: ImportSpecifier[] = [];
    for (const group of splitTopLevel(t.slice(open + 1, close))) {
      let parts = group;
      let typeOnly = false;
      if ((parts.length === 2 || parts.length === 4) && isIdent(parts[0], 'type')) {
        typeOnly = true;
        parts = parts.slice(1);
      }
      const imported = parts[0]?.value ?? '';
      const local = parts.length === 3 && isIdent(parts[1], 'as') ? (parts[2] as Token).value : imported;
      specifiers.push({ imported, local, typeOnly });
    }
    return { specifiers, close };
  };

  const parseImport = (i: number): number => {
    const start = t[i] as Token;
    const next = t[i + 1];
    if (isPunct(next, '(')) {
      loaders.push(construct('dynamic import()', start));
      return i;
    }
    if (isPunct(next, '.')) {
      importMeta.push(construct('import.meta', start));
      return i + 2;
    }
    let j = i + 1;
    let typeOnly = false;
    if (
      isIdent(t[j], 'type') &&
      !(isIdent(t[j + 1], 'from') && t[j + 2]?.kind === 'string') &&
      (t[j + 1]?.kind === 'ident' || isPunct(t[j + 1], '{') || isPunct(t[j + 1], '*'))
    ) {
      typeOnly = true;
      j += 1;
    }
    if (t[j]?.kind === 'string') {
      imports.push({
        specifier: (t[j] as Token).value, line: start.line, column: start.column, typeOnly,
        sideEffectOnly: true, defaultName: null, namespaceName: null, named: [],
      });
      return skipAttributes(j + 1) - 1;
    }
    let defaultName: string | null = null;
    let namespaceName: string | null = null;
    let named: ImportSpecifier[] = [];
    if (isIdent(t[j]) && !isIdent(t[j], 'from')) {
      if (isPunct(t[j + 1], '=')) {
        loaders.push(construct('import-equals require', start));
        return j + 1;
      }
      defaultName = (t[j] as Token).value;
      j += 1;
      if (isPunct(t[j], ',')) j += 1;
    }
    if (isPunct(t[j], '*')) {
      if (!isIdent(t[j + 1], 'as') || !isIdent(t[j + 2])) {
        unsupported.push(construct('malformed namespace import', start));
        return j;
      }
      namespaceName = (t[j + 2] as Token).value;
      j += 3;
    } else if (isPunct(t[j], '{')) {
      const parsed = parseSpecifiers(j);
      named = parsed.specifiers;
      j = parsed.close + 1;
    }
    if (!isIdent(t[j], 'from') || t[j + 1]?.kind !== 'string') {
      unsupported.push(construct('unsupported import syntax', start));
      return j;
    }
    imports.push({
      specifier: (t[j + 1] as Token).value, line: start.line, column: start.column, typeOnly,
      sideEffectOnly: false, defaultName, namespaceName, named,
    });
    return skipAttributes(j + 2) - 1;
  };

  const record = (
    name: string, kind: ExportKind, token: Token,
    extra: Partial<Omit<ExportRecord, 'name' | 'kind' | 'line' | 'column'>> = {},
  ): void => {
    exports.push({
      name, kind, line: token.line, column: token.column, params: null, returnType: null,
      typeParameters: false, bodiless: false, typeText: null, local: null, ...extra,
    });
  };

  const parseFunction = (k: number, kind: ExportKind, start: Token): number => {
    // `k` points at the `function` keyword.
    k += 1;
    if (isPunct(t[k], '*')) {
      kind = 'generator';
      k += 1;
    }
    if (!isIdent(t[k])) {
      unsupported.push(construct('anonymous exported function', start));
      return k;
    }
    const name = (t[k] as Token).value;
    k += 1;
    let typeParameters = false;
    if (isPunct(t[k], '<')) {
      typeParameters = true;
      k = matching(t, k, '<', '>') + 1;
    }
    if (!isPunct(t[k], '(')) {
      unsupported.push(construct('unsupported function declaration', start));
      return k;
    }
    const close = matching(t, k, '(', ')');
    const params = splitTopLevel(t.slice(k + 1, close)).map(parseParam);
    k = close + 1;
    let returnType: string | null = null;
    if (isPunct(t[k], ':')) {
      const begin = k + 1;
      let depth = 0;
      k = begin;
      while (k < t.length) {
        const token = t[k] as Token;
        if (depth === 0 && (isPunct(token, '{') || isPunct(token, ';'))) break;
        if (token.kind === 'punct' && (token.value === '(' || token.value === '[' || token.value === '<')) depth += 1;
        if (token.kind === 'punct' && (token.value === ')' || token.value === ']' || token.value === '>')) depth -= 1;
        k += 1;
      }
      returnType = normalizeTokens(t.slice(begin, k));
    }
    record(name, kind, start, { params, returnType, typeParameters, bodiless: !isPunct(t[k], '{') });
    return k - 1;
  };

  const parseExport = (i: number): number => {
    const start = t[i] as Token;
    let j = i + 1;
    if (isPunct(t[j], '*')) {
      reexports.push(construct('export * from', start));
      while (j < t.length && t[j]?.kind !== 'string') j += 1;
      return skipAttributes(j + 1) - 1;
    }
    let listTypeOnly = false;
    if (isIdent(t[j], 'type') && isPunct(t[j + 1], '{')) {
      listTypeOnly = true;
      j += 1;
    }
    if (isPunct(t[j], '{')) {
      const { specifiers, close } = parseSpecifiers(j);
      if (isIdent(t[close + 1], 'from')) {
        reexports.push(construct(listTypeOnly ? 'export type { } from' : 'export { } from', start));
        return skipAttributes(close + 3) - 1;
      }
      for (const specifier of specifiers) {
        // Export lists name the exported binding in `local` position after `as`.
        record(specifier.local, 'list', start, { local: specifier.imported });
        listedLocals.push({ local: specifier.imported, token: start });
      }
      return close;
    }
    if (isIdent(t[j], 'default')) {
      record('default', 'default', start);
      return j;
    }
    if (isIdent(t[j], 'import')) {
      loaders.push(construct('export import alias', start));
      return j;
    }
    if (isPunct(t[j], '=')) {
      loaders.push(construct('export = assignment', start));
      return j;
    }
    let declared = false;
    if (isIdent(t[j], 'declare')) {
      declared = true;
      j += 1;
    }
    if (isIdent(t[j], 'async') && isIdent(t[j + 1], 'function')) {
      return parseFunction(j + 1, 'async-function', start);
    }
    if (isIdent(t[j], 'function')) {
      return parseFunction(j, declared ? 'declare' : 'function', start);
    }
    if (isIdent(t[j], 'const') && isIdent(t[j + 1], 'enum')) {
      record(t[j + 2]?.value ?? '', 'enum', start);
      return j + 2;
    }
    if (isIdent(t[j], 'const') || isIdent(t[j], 'let') || isIdent(t[j], 'var')) {
      const kind = (t[j] as Token).value as ExportKind;
      record(isIdent(t[j + 1]) ? (t[j + 1] as Token).value : '', kind, start);
      return j + 1;
    }
    if (isIdent(t[j], 'abstract') && isIdent(t[j + 1], 'class')) j += 1;
    if (isIdent(t[j], 'class')) {
      record(t[j + 1]?.value ?? '', 'class', start);
      return j + 1;
    }
    if (isIdent(t[j], 'enum') || isIdent(t[j], 'namespace') || isIdent(t[j], 'module')) {
      record(t[j + 1]?.value ?? '', isIdent(t[j], 'enum') ? 'enum' : 'namespace', start);
      return j + 1;
    }
    if (isIdent(t[j], 'interface') && isIdent(t[j + 1])) {
      const name = (t[j + 1] as Token).value;
      let k = j + 2;
      while (k < t.length && !isPunct(t[k], '{')) k += 1;
      const close = matching(t, k, '{', '}');
      record(name, 'interface', start, { typeText: normalizeTokens(t.slice(k, close + 1)) });
      return close;
    }
    if (isIdent(t[j], 'type') && isIdent(t[j + 1])) {
      const name = (t[j + 1] as Token).value;
      let k = j + 2;
      let typeParameters = false;
      if (isPunct(t[k], '<')) {
        typeParameters = true;
        k = matching(t, k, '<', '>') + 1;
      }
      if (!isPunct(t[k], '=')) {
        unsupported.push(construct('unsupported type alias', start));
        return k;
      }
      const begin = k + 1;
      let depth = 0;
      k = begin;
      while (k < t.length) {
        const token = t[k] as Token;
        if (depth === 0 && k > begin && (isPunct(token, ';') ||
          (token.newlineBefore && token.kind === 'ident' && STATEMENT_KEYWORDS.has(token.value)))) break;
        if (token.kind === 'punct' && OPENERS.has(token.value)) depth += 1;
        if (token.kind === 'punct' && CLOSERS.has(token.value)) depth -= 1;
        k += 1;
      }
      record(name, 'type', start, { typeParameters, typeText: normalizeTokens(t.slice(begin, k)) });
      return k - 1;
    }
    unsupported.push(construct('unsupported export syntax', start));
    return j;
  };

  let depth = 0;
  for (let i = 0; i < t.length; i += 1) {
    const token = t[i] as Token;
    const prev = t[i - 1];
    const afterMember = isPunct(prev, '.') || isPunct(prev, '?.');
    if (token.kind === 'punct') {
      if (token.value === '{') depth += 1;
      else if (token.value === '}') depth -= 1;
      continue;
    }
    if (token.kind === 'string' && token.value === 'constructor' && isPunct(prev, '[')) {
      loaders.push(construct('constructor access', token));
      continue;
    }
    if (token.kind !== 'ident') continue;
    if (afterMember) {
      if (token.value === 'constructor') loaders.push(construct('constructor access', token));
      continue;
    }
    const objectKey = isPunct(t[i + 1], ':') && (isPunct(prev, '{') || isPunct(prev, ',') || isPunct(prev, ';'));
    if (objectKey) continue;
    if (token.value === 'import') {
      i = parseImport(i);
      continue;
    }
    if (token.value === 'export' && depth === 0) {
      i = parseExport(i);
      continue;
    }
    if (LOADER_GLOBALS.has(token.value)) {
      loaders.push(construct(token.value, token));
      continue;
    }
    if (AMBIENT_GLOBALS.has(token.value)) {
      const member = (isPunct(t[i + 1], '.') || isPunct(t[i + 1], '?.')) && isIdent(t[i + 2]) ? (t[i + 2] as Token).value : null;
      references.push({ name: token.value, member, line: token.line, column: token.column });
    }
  }

  const importedLocals = new Set<string>();
  for (const entry of imports) {
    if (entry.defaultName) importedLocals.add(entry.defaultName);
    if (entry.namespaceName) importedLocals.add(entry.namespaceName);
    for (const specifier of entry.named) importedLocals.add(specifier.local);
  }
  for (const listed of listedLocals) {
    if (importedLocals.has(listed.local)) reexports.push(construct(`export { ${listed.local} } of an imported binding`, listed.token));
  }

  return { imports, exports, reexports, loaders, unsupported, references, importMeta };
}
