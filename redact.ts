export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const MASK = '[REDACTED]';

/** Sensitive name phrases, matched on whole words; only the listed qualifier words may follow them. */
const PHRASES: readonly (readonly string[])[] = [['authorization'], ['private', 'key'], ['access', 'token']];
const QUALIFIERS: ReadonlySet<string> = new Set(['header', 'pem', 'value']);
const EXACT_NAMES = new Set(['refresh_token', 'device_code', 'user_code', 'client_secret', 'pgpassword', 'password', 'token', 'code']);
const COMPOUND_NAME = /^[a-z][\w-]*_(?:token|password|secret)$/i;

/** Words of an identifier: acronym runs, capitalized or lowercase words, and digit runs (`HTTPAuthorizationHeader` → http, authorization, header). */
const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;

const PRIVATE_KEY_BLOCK = /-----BEGIN ((?:[A-Z0-9]+ +)*PRIVATE +KEY)-----(?:[\s\S]*?-----END \1-----|[\s\S]*$)/g;
const PEM_BLOCK = /-----BEGIN ([A-Z][A-Z ]*)-----[\s\S]*?-----END \1-----/g;
const SCHEME = /(?:[Bb][Ee][Aa][Rr][Ee][Rr]\s+|[Bb]asic[ \t]+)/;
const LEADING_SCHEME = new RegExp(`^${SCHEME.source}`);
const UNQUOTED = new RegExp(String.raw`(?:${SCHEME.source})?(?:\[REDACTED\]|[^\s;,&"'()<>{}\[\]]+)`, 'y');
const COOKIE_VALUE = /[^\s;,"'\\]+/y;
const NEXT_FIELD = /\s+([A-Za-z][\w-]*)\s*[:=]/y;
const METADATA_WORDS = new Set(['count', 'length', 'status', 'label', 'ok']);

const TEXT_PATTERN = new RegExp([
  String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_\w{20,})\b`,
  String.raw`(?<![\w-])(?<cookie>__Host-[a-z]+_[a-z]+=)`,
  String.raw`(?<![\w-])(?<quote>(?:\\?["'])?)(?<name>[A-Za-z][\w-]*)\k<quote>\s*[:=]\s*`,
  String.raw`(?<![\w-])(?<scheme>${SCHEME.source})(?<credential>[\w.~+/-]+=*)`,
].join('|'), 'g');

function isSensitiveName(name: string): boolean {
  if (EXACT_NAMES.has(name.toLowerCase()) || COMPOUND_NAME.test(name)) return true;
  const words = (name.match(WORD) ?? []).map((word) => word.toLowerCase());
  return PHRASES.some((phrase) => words.some((_word, start) =>
    phrase.every((part, offset) => words[start + offset] === part) &&
    words.slice(start + phrase.length).every((word) => QUALIFIERS.has(word))));
}

function isStatus(name: string, value: JsonValue): boolean {
  return name.toLowerCase() === 'code' && (typeof value === 'string' || typeof value === 'number') &&
    /^[1-5]\d\d$/.test(String(value));
}

function assignmentSpan(source: string, offset: number, name: string | undefined): [number, number] | null {
  let start = offset;
  let end = source.length;
  const escaped = source[start] === '\\';
  const quote = source[escaped ? start + 1 : start];
  if (quote === '"' || quote === "'") {
    start += escaped ? 2 : 1;
    // One serialized layer uses \" as its delimiter and \\\" for an embedded quote.
    let slashes = 0;
    for (let i = start; i < source.length; i++) {
      if (source[i] === quote && (escaped ? slashes % 4 === 1 : slashes % 2 === 0)) {
        end = escaped ? i - 1 : i;
        break;
      }
      slashes = source[i] === '\\' ? slashes + 1 : 0;
    }
  } else {
    const pattern = name === undefined ? COOKIE_VALUE : UNQUOTED;
    pattern.lastIndex = start;
    if (!pattern.test(source)) return null;
    end = pattern.lastIndex;
  }
  if (name !== undefined) {
    const value = source.slice(start, end);
    if (isStatus(name, value)) return null;
    start += LEADING_SCHEME.exec(value)?.[0].length ?? 0;
  }
  return start < end ? [start, end] : null;
}

function schemeAssignmentSpan(source: string, index: number, scheme: string, credential: string): [number, number] | null {
  const separator = credential.indexOf('=');
  if (separator < 0) return null;
  const name = credential.slice(0, separator);
  if (!/^[A-Za-z][\w-]*$/.test(name) || !isSensitiveName(name)) return null;

  const credentialStart = index + scheme.length;
  const end = credentialStart + credential.length;
  const quote = source[index - 1];
  if (quote === '"' || quote === "'") {
    const delimiter = source[index - 2] === '\\' ? `\\${quote}` : quote;
    if (source.startsWith(delimiter, end)) return null;
  }

  // A separate metadata or credential field is not a value. Otherwise prefer masking
  // the full assignment, since its value can itself contain ':' or '='.
  NEXT_FIELD.lastIndex = end;
  const next = NEXT_FIELD.exec(source)?.[1];
  if (next) {
    const lastWord = next.match(WORD)?.at(-1);
    if (isSensitiveName(next) || (lastWord && METADATA_WORDS.has(lastWord.toLowerCase()))) return null;
  }

  let offset = credentialStart + separator + 1;
  while (offset < source.length && /\s/.test(source[offset])) offset++;
  const span = assignmentSpan(source, offset, name);
  return span && span[1] > end ? span : null;
}

export function redactText(text: string): string {
  const source = text.replace(PRIVATE_KEY_BLOCK, MASK).replace(PEM_BLOCK, MASK);
  const pattern = new RegExp(TEXT_PATTERN);
  let result = '';
  let copied = 0;
  for (let match = pattern.exec(source); match !== null; match = pattern.exec(source)) {
    const { name, scheme, credential, cookie } = match.groups ?? {};
    let start = match.index;
    if (name !== undefined || cookie !== undefined) {
      const span = (cookie !== undefined || isSensitiveName(name)) && assignmentSpan(source, pattern.lastIndex, name);
      if (!span) {
        // A non-sensitive assignment prefix can itself contain a standalone token.
        pattern.lastIndex = match.index + 1;
        continue;
      }
      [start, pattern.lastIndex] = span;
    } else if (scheme !== undefined) {
      const span = schemeAssignmentSpan(source, match.index, scheme, credential);
      if (span) {
        [start, pattern.lastIndex] = span;
      } else if (credential.length < 8 || (/^basic/i.test(scheme) && !/[^a-z]/.test(credential))) {
        pattern.lastIndex = match.index + 1;
        continue;
      } else {
        start += scheme.length;
      }
    }
    result += source.slice(copied, start) + MASK;
    copied = pattern.lastIndex;
  }
  return result + source.slice(copied);
}

export function redactJSON(value: JsonValue): JsonValue {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactJSON(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, isSensitiveName(key) && !isStatus(key, item) ? MASK : redactJSON(item)]));
  }
  return value;
}
