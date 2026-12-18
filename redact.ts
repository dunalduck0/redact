export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const MASK = '[REDACTED]';

/** Sensitive name phrases, matched on whole words; only the listed qualifier words may follow them. */
const PHRASES: readonly (readonly string[])[] = [['authorization'], ['private', 'key'], ['access', 'token']];
const QUALIFIERS: ReadonlySet<string> = new Set(['header', 'pem', 'value']);

/** Words of an identifier: acronym runs, capitalized or lowercase words, and digit runs (`HTTPAuthorizationHeader` → http, authorization, header). */
const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;

const PRIVATE_KEY_BLOCK = /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY-----(?:[\s\S]*?-----END \1PRIVATE KEY-----|[\s\S]*$)/g;
const SCHEME = /^(?:[Bb]earer|[Bb]asic)[ \t]+/;

/**
 * Either an assignment (`name=value`, `name: value`, `"name": "value"`) or a standalone
 * `Bearer`/`Basic` credential. Unquoted values stop at whitespace and common delimiters.
 */
const TEXT_PATTERN = new RegExp([
  String.raw`(?<![\w-])(?<quote>["']?)(?<name>[A-Za-z][\w-]*)\k<quote>(?<separator>[ \t]*[:=][ \t]*)`,
  String.raw`(?<value>"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|(?:(?:[Bb]earer|[Bb]asic)[ \t]+)?(?:\[REDACTED\]|[^\s;,&"'()<>{}\[\]]+))`,
  String.raw`|(?<![\w-])(?<scheme>(?:[Bb]earer|[Bb]asic)[ \t]+)(?<credential>[\w.~+/-]+=*)`,
].join(''), 'g');

function isSensitiveName(name: string): boolean {
  const words = (name.match(WORD) ?? []).map((word) => word.toLowerCase());
  return PHRASES.some((phrase) => words.some((_word, start) =>
    phrase.every((part, offset) => words[start + offset] === part) &&
    words.slice(start + phrase.length).every((word) => QUALIFIERS.has(word))));
}

/** A standalone credential must look like a token, not prose (`Bearer of good news`). */
function isCredential(token: string): boolean {
  return token.length >= 8 && /[^a-z]/.test(token);
}

function maskValue(value: string): string {
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
  const inner = quote ? value.slice(1, -1) : value;
  const scheme = SCHEME.exec(inner)?.[0] ?? '';
  return inner.length === scheme.length ? value : `${quote}${scheme}${MASK}${quote}`;
}

function replacement(groups: Record<string, string | undefined>): string | null {
  if (groups.name !== undefined) {
    if (!isSensitiveName(groups.name)) return null;
    return `${groups.quote}${groups.name}${groups.quote}${groups.separator}${maskValue(groups.value as string)}`;
  }
  return isCredential(groups.credential as string) ? `${groups.scheme}${MASK}` : null;
}

export function redactText(text: string): string {
  const source = text.replace(PRIVATE_KEY_BLOCK, MASK);
  const pattern = new RegExp(TEXT_PATTERN);
  let result = '';
  let copied = 0;
  for (let match = pattern.exec(source); match !== null; match = pattern.exec(source)) {
    const replaced = replacement(match.groups ?? {});
    if (replaced === null) {
      // Rescan from the next character so text inside an unmatched candidate (e.g. a quoted value) is still examined.
      pattern.lastIndex = match.index + 1;
      continue;
    }
    result += source.slice(copied, match.index) + replaced;
    copied = pattern.lastIndex;
  }
  return result + source.slice(copied);
}

export function redactJSON(value: JsonValue): JsonValue {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactJSON(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, isSensitiveName(key) ? MASK : redactJSON(item)]));
  }
  return value;
}
