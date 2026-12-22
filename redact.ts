export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface RedactTextOptions {
  readonly exactSecrets?: readonly string[];
  readonly maxInputLength?: number;
}

export interface RedactJSONOptions extends RedactTextOptions {
  readonly maxDepth?: number;
}

export class RedactionLimitError extends RangeError {
  override name = 'RedactionLimitError';
}

type Span = [number, number];

const MASK = '[REDACTED]';

/** Sensitive name phrases, matched on whole words; only the listed qualifier words may follow them. */
const PHRASES: readonly (readonly string[])[] = [['authorization'], ['private', 'key'], ['access', 'token']];
const QUALIFIERS: ReadonlySet<string> = new Set(['header', 'pem', 'value']);
const EXACT_NAMES = new Set(['refresh_token', 'device_code', 'user_code', 'client_secret', 'pgpassword', 'password', 'token', 'code']);
const COMPOUND_NAME = /^[a-z][\w-]*[_-](?:token|password|secret)$/i;
const SESSION_COOKIE = /^__Host-[a-z]+_(?:session|signin)$/;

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

// A password can contain nested groups. A closing parenthesis outside them
// belongs to the surrounding prose, as does sentence punctuation after a group.
function passwordEnd(source: string, end: number): number {
  let depth = 0;
  for (; end < source.length; end++) {
    const char = source[end];
    if (/[\s;,&"'<>{}\[\]]/.test(char)) break;
    if (char === '(') depth++;
    if (char === ')') {
      if (!depth) break;
      depth--;
    }
  }
  let punctuation = end;
  while (/[.!?]/.test(source[punctuation - 1])) punctuation--;
  return source[punctuation - 1] === ')' ? punctuation : end;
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
    end = pattern.test(source) ? pattern.lastIndex : start;
    if (source[end] === '(' && name !== undefined && /password$/i.test(name)) {
      end = passwordEnd(source, end);
    }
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

function* textSpans(source: string): Generator<Span> {
  const pattern = new RegExp(TEXT_PATTERN);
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
      } else if (!isStandaloneCredential(scheme, credential)) {
        pattern.lastIndex = match.index + 1;
        continue;
      } else {
        start += scheme.length;
      }
    }
    yield [start, pattern.lastIndex];
  }
}

function isStandaloneCredential(scheme: string, credential: string): boolean {
  if (/^basic/i.test(scheme)) return credential.length >= 8 && /[^a-z]/.test(credential);
  return credential.length >= 8 || (credential.length === 7 && /[\w~+/-]\.[\w~+/-]/.test(credential));
}

function validateSecrets(secrets: readonly string[] | undefined): readonly string[] {
  if (secrets === undefined) return [];
  if (!Array.isArray(secrets)) throw new TypeError('exactSecrets must be an array');
  const unique = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length < 4) {
      throw new TypeError('exactSecrets must contain strings of at least 4 UTF-16 code units');
    }
    unique.add(secret);
  }
  return [...unique];
}

function literalSpans(text: string, secrets: readonly string[]): Span[] {
  const spans: Span[] = [];
  for (const secret of secrets) {
    let run: Span | undefined;
    for (let i = text.indexOf(secret); i !== -1; i = text.indexOf(secret, i + 1)) {
      if (run && i < run[1]) {
        run[1] = i + secret.length;
      } else {
        run = [i, i + secret.length];
        spans.push(run);
      }
    }
  }
  return spans;
}

// Preserve the detector's two PEM passes, mapping boundaries back to the input
// so a literal can start inside a block and end outside it (or vice versa).
function addDetectorSpans(text: string, spans: Span[]): void {
  let source = text;
  let offsets: number[] | undefined;
  const original = (i: number): number => offsets ? offsets[i] : i;
  for (const pattern of [PRIVATE_KEY_BLOCK, PEM_BLOCK]) {
    const next: number[] = [];
    let copied = 0;
    const masked = source.replace(pattern, (block: string, _label: string, start: number) => {
      spans.push([original(start), original(start + block.length)]);
      for (let i = copied; i < start; i++) next.push(original(i));
      for (let i = 0; i < MASK.length; i++) next.push(original(start));
      copied = start + block.length;
      return MASK;
    });
    if (copied) {
      for (let i = copied; i <= source.length; i++) next.push(original(i));
      offsets = next;
      source = masked;
    }
  }
  for (const [start, end] of textSpans(source)) spans.push([original(start), original(end)]);
}

function maskSpans(text: string, spans: Iterable<Span>): string {
  let result = '';
  let copied = 0;
  for (const [start, end] of spans) {
    if (start >= copied) result += text.slice(copied, start) + MASK;
    copied = Math.max(copied, end);
  }
  return result + text.slice(copied);
}

function redactString(text: string, secrets: readonly string[], key = false): string {
  if (secrets.length) {
    const spans = literalSpans(text, secrets);
    if (spans.length) {
      if (!key) addDetectorSpans(text, spans);
      return maskSpans(text, spans.sort(([a], [b]) => a - b));
    }
  }
  if (key) return text;
  const source = text.replace(PRIVATE_KEY_BLOCK, MASK).replace(PEM_BLOCK, MASK);
  return maskSpans(source, textSpans(source));
}

function validateLimit(limit: number | undefined, name: string): number {
  if (limit === undefined) return Infinity;
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError(`${name} must be a non-negative safe integer`);
  return limit;
}

export function redactText(text: string): string;
export function redactText(text: string, options?: RedactTextOptions): string;
export function redactText(text: string, options?: RedactTextOptions): string {
  if (text.length > validateLimit(options?.maxInputLength, 'maxInputLength')) {
    throw new RedactionLimitError('Input exceeds maxInputLength');
  }
  return redactString(text, validateSecrets(options?.exactSecrets));
}

function checkJSONLimits(root: JsonValue, options: RedactJSONOptions): void {
  const length = validateLimit(options.maxInputLength, 'maxInputLength');
  const depth = validateLimit(options.maxDepth, 'maxDepth');
  if (length === Infinity && depth === Infinity) return;

  let used = 0;
  function count(text: string): void {
    used += text.length;
    if (used > length) throw new RedactionLimitError('Input exceeds maxInputLength');
  }

  // Keep one iterator per ancestor rather than queueing every sibling.
  function* children(value: JsonValue, level: number): Generator<JsonValue> {
    if (Array.isArray(value)) {
      if (value.length && level >= depth) throw new RedactionLimitError('Input exceeds maxDepth');
      for (const item of value) yield item;
    } else if (value !== null && typeof value === 'object') {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        if (level >= depth) throw new RedactionLimitError('Input exceeds maxDepth');
        count(key);
        yield value[key];
      }
    }
  }

  if (typeof root === 'string') count(root);
  const stack = [children(root, 0)];
  while (stack.length) {
    const next = stack[stack.length - 1].next();
    if (next.done) stack.pop();
    else if (typeof next.value === 'string') count(next.value);
    else if (next.value !== null && typeof next.value === 'object') stack.push(children(next.value, stack.length));
  }
}

export function redactJSON(value: JsonValue): JsonValue;
export function redactJSON(value: JsonValue, options?: RedactJSONOptions): JsonValue;
export function redactJSON(value: JsonValue, options?: RedactJSONOptions): JsonValue {
  if (options) checkJSONLimits(value, options);
  const secrets = validateSecrets(options?.exactSecrets);
  const pending: (() => void)[] = [];
  function copy(item: JsonValue): JsonValue {
    if (typeof item === 'string') return redactString(item, secrets);
    if (item === null || typeof item !== 'object') return item;
    if (Array.isArray(item)) {
      const array: JsonValue[] = [];
      pending.push(() => {
        for (const element of item) array.push(copy(element));
      });
      return array;
    }
    const object: Record<string, JsonValue> = {};
    pending.push(() => {
      for (const [key, child] of Object.entries(item)) {
        const outputKey = redactString(key, secrets, true);
        if (Object.hasOwn(object, outputKey)) throw new TypeError('Redacted JSON keys collide');
        const sensitive = SESSION_COOKIE.test(key) || (isSensitiveName(key) && !isStatus(key, child));
        // Like Object.fromEntries, define a data property even for "__proto__".
        Object.defineProperty(object, outputKey, {
          value: sensitive ? MASK : copy(child),
          enumerable: true, writable: true, configurable: true,
        });
      }
    });
    return object;
  }
  const result = copy(value);
  while (pending.length) pending.pop()!();
  return result;
}
