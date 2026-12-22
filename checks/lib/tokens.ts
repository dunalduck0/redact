/**
 * Lexer for erasable TypeScript sources. It understands comments, string and
 * template literals (with nested substitutions), regular expression literals,
 * and escaped identifiers, so that structural checks never treat comment or
 * literal contents as code.
 */
export type TokenKind = 'ident' | 'private' | 'string' | 'template' | 'number' | 'regex' | 'punct';

export interface Token {
  readonly kind: TokenKind;
  /** Decoded identifier/string value; `open`/`close` for template chunks. */
  readonly value: string;
  readonly line: number;
  readonly column: number;
  readonly newlineBefore: boolean;
}

export class TokenizeError extends Error {
  readonly line: number;
  readonly column: number;
  constructor(message: string, line: number, column: number) {
    super(`${message} at ${line}:${column}`);
    this.name = 'TokenizeError';
    this.line = line;
    this.column = column;
  }
}

const REGEX_AFTER_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw',
  'case', 'do', 'else', 'yield', 'await', 'extends',
]);
const ID_START = /[\p{ID_Start}$_]/u;
const ID_CONTINUE = /[\p{ID_Continue}$\u200c\u200d]/u;
const DIGIT = /[0-9]/;
const NUMBER = /^(?:0[xXoObB][0-9a-fA-F_]+n?|(?:[0-9][0-9_]*\.?[0-9_]*|\.[0-9][0-9_]*)(?:[eE][+-]?[0-9][0-9_]*)?n?)/;
const LINE_TERMINATORS = new Set(['\n', '\u2028', '\u2029']);

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const templateDepths: number[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let newline = true;
  let tokenLine = 1;
  let tokenColumn = 1;

  const fail = (message: string): never => {
    throw new TokenizeError(message, line, i - lineStart + 1);
  };
  const advanceLine = (): void => {
    line += 1;
    lineStart = i + 1;
  };
  const push = (kind: TokenKind, value: string): void => {
    tokens.push({ kind, value, line: tokenLine, column: tokenColumn, newlineBefore: newline });
    newline = false;
  };
  const readHex = (length: number): number => {
    const hex = source.slice(i, i + length);
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== length) fail('invalid escape sequence');
    i += length;
    return Number.parseInt(hex, 16);
  };
  const readUnicodeEscape = (): string => {
    // Positioned just after `\u`.
    if (source[i] === '{') {
      const close = source.indexOf('}', i);
      if (close < 0) fail('invalid unicode escape');
      const hex = source.slice(i + 1, close);
      if (!/^[0-9a-fA-F]+$/.test(hex)) fail('invalid unicode escape');
      const codePoint = Number.parseInt(hex, 16);
      if (codePoint > 0x10ffff) fail('invalid unicode escape');
      i = close + 1;
      return String.fromCodePoint(codePoint);
    }
    return String.fromCharCode(readHex(4));
  };
  const regexAllowed = (): boolean => {
    const prev = tokens.at(-1);
    if (prev === undefined) return true;
    if (prev.kind === 'punct') return prev.value !== ')' && prev.value !== ']' && prev.value !== '}';
    if (prev.kind === 'ident') return REGEX_AFTER_KEYWORDS.has(prev.value);
    if (prev.kind === 'template') return prev.value === 'open';
    return false;
  };
  const readTemplateChunk = (): void => {
    // Positioned just after the opening backtick or the `}` closing a substitution.
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') {
        if (source[i + 1] === '\n') advanceLine();
        i += 2;
        continue;
      }
      if (ch === '`') {
        i += 1;
        push('template', 'close');
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        push('template', 'open');
        templateDepths.push(0);
        return;
      }
      if (ch === '\n') advanceLine();
      i += 1;
    }
    fail('unterminated template literal');
  };

  if (source.startsWith('#!')) {
    while (i < n && source[i] !== '\n') i += 1;
  }

  while (i < n) {
    const ch = source[i] as string;
    const next = source[i + 1];
    if (LINE_TERMINATORS.has(ch)) {
      advanceLine();
      i += 1;
      newline = true;
      continue;
    }
    if (/\s/.test(ch) || ch === '\ufeff') {
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < n && !LINE_TERMINATORS.has(source[i] as string)) i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close < 0) fail('unterminated block comment');
      for (let k = i + 2; k < close; k += 1) {
        if (source[k] === '\n') {
          line += 1;
          lineStart = k + 1;
          newline = true;
        }
      }
      i = close + 2;
      continue;
    }

    tokenLine = line;
    tokenColumn = i - lineStart + 1;

    if (ch === '"' || ch === "'") {
      i += 1;
      let value = '';
      for (;;) {
        if (i >= n) fail('unterminated string literal');
        const c = source[i] as string;
        if (c === ch) {
          i += 1;
          break;
        }
        if (c === '\n' || c === '\r') fail('unterminated string literal');
        if (c !== '\\') {
          value += c;
          i += 1;
          continue;
        }
        const e = source[i + 1];
        i += 2;
        switch (e) {
          case 'n': value += '\n'; break;
          case 't': value += '\t'; break;
          case 'r': value += '\r'; break;
          case 'b': value += '\b'; break;
          case 'f': value += '\f'; break;
          case 'v': value += '\v'; break;
          case '0': value += '\0'; break;
          case 'x': value += String.fromCharCode(readHex(2)); break;
          case 'u': value += readUnicodeEscape(); break;
          case '\r':
            if (source[i] === '\n') i += 1;
            line += 1;
            lineStart = i;
            break;
          case '\n':
            line += 1;
            lineStart = i;
            break;
          case undefined: fail('unterminated string literal'); break;
          default: value += e;
        }
      }
      push('string', value);
      continue;
    }

    if (ch === '`') {
      i += 1;
      readTemplateChunk();
      continue;
    }

    if (ch === '}' && templateDepths.length > 0 && templateDepths.at(-1) === 0) {
      templateDepths.pop();
      i += 1;
      readTemplateChunk();
      continue;
    }

    if (ID_START.test(ch) || ch === '\\' || (ch === '#' && next !== undefined && (ID_START.test(next) || next === '\\'))) {
      const isPrivate = ch === '#';
      if (isPrivate) i += 1;
      let value = '';
      while (i < n) {
        const c = source[i] as string;
        if (c === '\\') {
          if (source[i + 1] !== 'u') fail('invalid identifier escape');
          i += 2;
          value += readUnicodeEscape();
          continue;
        }
        const codePoint = source.codePointAt(i) as number;
        const char = String.fromCodePoint(codePoint);
        if (!(value === '' ? ID_START : ID_CONTINUE).test(char)) break;
        value += char;
        i += char.length;
      }
      if (value === '') fail('invalid identifier');
      push(isPrivate ? 'private' : 'ident', value);
      continue;
    }

    if (DIGIT.test(ch) || (ch === '.' && next !== undefined && DIGIT.test(next))) {
      const match = NUMBER.exec(source.slice(i, i + 64));
      const text = match?.[0] ?? ch;
      i += text.length;
      push('number', text);
      continue;
    }

    if (ch === '/' && regexAllowed()) {
      const begin = i;
      i += 1;
      let inClass = false;
      for (;;) {
        if (i >= n || source[i] === '\n') fail('unterminated regular expression');
        const c = source[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        i += 1;
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      while (i < n && ID_CONTINUE.test(source[i] as string)) i += 1;
      push('regex', source.slice(begin, i));
      continue;
    }

    let punct = ch;
    if (ch === '?' && next === '.' && !DIGIT.test(source[i + 2] ?? '')) punct = '?.';
    else if (ch === '.' && next === '.' && source[i + 2] === '.') punct = '...';
    else if (ch === '=' && next === '>') punct = '=>';
    if (punct === '{' && templateDepths.length > 0) {
      templateDepths[templateDepths.length - 1] = (templateDepths.at(-1) as number) + 1;
    } else if (punct === '}' && templateDepths.length > 0) {
      templateDepths[templateDepths.length - 1] = (templateDepths.at(-1) as number) - 1;
    }
    i += punct.length;
    push('punct', punct);
  }
  if (templateDepths.length > 0) fail('unterminated template substitution');
  return tokens;
}
