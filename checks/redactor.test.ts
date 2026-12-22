import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { deepCopy, jsonProblem } from './lib/json.ts';
import { redactJSON, redactText, RedactionLimitError, type JsonValue } from '../redact.ts';

const MASK = '[REDACTED]';
type Redact = (value: JsonValue) => JsonValue;

function containers(value: unknown, found: object[] = []): object[] {
  if (value !== null && typeof value === 'object') {
    found.push(value);
    for (const item of Object.values(value)) containers(item, found);
  }
  return found;
}

/** C-01 contract check: exact result, unchanged input, no shared containers, JSON output, idempotency. */
function checkRedaction(redact: Redact, input: JsonValue, expected: JsonValue): void {
  const before = deepCopy(input);
  const first = redact(input);
  assert.deepStrictEqual(input, before, 'C-01: input was mutated');
  assert.equal(jsonProblem(first), null, 'C-01: result is not JSON');
  assert.deepStrictEqual(first, expected, 'C-01: result differs from the expected redaction');
  const inputContainers = new Set(containers(input));
  assert.ok(containers(first).every((node) => !inputContainers.has(node)), 'C-01: result shares a container with the input');
  assert.deepStrictEqual(redact(first), first, 'C-01: redaction is not idempotent');
}

const DESIGN_TEXT = 'sent Bearer DEMO_HEADER; accessTokenValue=DEMO_ONE; accessTokenValue=DEMO_TWO; tokenCount=2';
const DESIGN_TEXT_EXPECTED = 'sent Bearer [REDACTED]; accessTokenValue=[REDACTED]; accessTokenValue=[REDACTED]; tokenCount=2';

const DESIGN_TREE: JsonValue = {
  entries: [
    {
      authorizationHeader: 'Bearer DEMO_HEADER', privateKeyPem: 'DEMO_KEY', accessTokenValue: 'DEMO_TOKEN', tokenCount: 2, label: 'DEMO_FIRST',
    },
    { label: 'DEMO_SECOND' },
  ],
};
const DESIGN_TREE_EXPECTED: JsonValue = {
  entries: [
    { authorizationHeader: MASK, privateKeyPem: MASK, accessTokenValue: MASK, tokenCount: 2, label: 'DEMO_FIRST' },
    { label: 'DEMO_SECOND' },
  ],
};

const ACRONYM_INPUT: JsonValue = {
  HTTPAuthorizationHeader: 'DEMO_OPAQUE_A', HTTPPrivateKeyPem: 'DEMO_OPAQUE_B', APIAccessTokenValue: 'DEMO_OPAQUE_C', tokenCount: 3,
};
const ACRONYM_EXPECTED: JsonValue = {
  HTTPAuthorizationHeader: MASK, HTTPPrivateKeyPem: MASK, APIAccessTokenValue: MASK, tokenCount: 3,
};

const PEM = '-----BEGIN PRIVATE KEY-----\nDEMO_KEY_LINE_ONE\nDEMO_KEY_LINE_TWO\n-----END PRIVATE KEY-----';

const TEXT_CASES: readonly (readonly [string, string, string])[] = [
  ['design mixed text keeps the Bearer scheme', DESIGN_TEXT, DESIGN_TEXT_EXPECTED],
  ['two assignments in one string', 'accessTokenValue=DEMO_ONE; accessTokenValue=DEMO_TWO; tokenCount=2', 'accessTokenValue=[REDACTED]; accessTokenValue=[REDACTED]; tokenCount=2'],
  ['private key block with surrounding text', `loaded:\n${PEM}\ndone`, 'loaded:\n[REDACTED]\ndone'],
  ['typed private key block', 'a -----BEGIN RSA PRIVATE KEY-----\nDEMO_RSA\n-----END RSA PRIVATE KEY----- b', 'a [REDACTED] b'],
  ['unterminated private key block', 'x -----BEGIN PRIVATE KEY-----\nDEMO_TRUNCATED', 'x [REDACTED]'],
  ['public key block', '-----BEGIN PUBLIC KEY-----\nDEMO_PUBLIC\n-----END PUBLIC KEY-----', MASK],
  ['matching PEM labels and multiple blocks', 'a -----BEGIN DEMO  BLOCK-----\r\nDEMO_A\r\nDEMO_B\r\n-----END DEMO  BLOCK----- b -----BEGIN CERTIFICATE-----\nDEMO_C\n-----END CERTIFICATE----- c', 'a [REDACTED] b [REDACTED] c'],
  ['mismatched private key end masks through EOF', 'a -----BEGIN EC PRIVATE KEY-----\nDEMO_A\n-----END PRIVATE KEY----- b', 'a [REDACTED]'],
  ['spaced incomplete private key', '-----BEGIN EC  PRIVATE KEY-----\nDEMO_A', MASK],
  ['whole GitHub tokens beside punctuation', '(ghp_DEMODEMODEMODEMO), github_pat_DEMO_DEMO_DEMO_DEMO_!', '([REDACTED]), [REDACTED]!'],
  ['arbitrary Bearer case, whitespace, alphabet and padding', 'bEaReR\n\tDEMO_A.~/+-==; BEARER  DEMO_NEXT', 'bEaReR\n\t[REDACTED]; BEARER  [REDACTED]'],
  ['lowercase Bearer payload at minimum length', 'Bearer demodemo', 'Bearer [REDACTED]'],
  ['short dotted Bearer after a prefix', 'failed: Bearer DEMO.ab; bEaReR\tdem.ode', 'failed: Bearer [REDACTED]; bEaReR\t[REDACTED]'],
  ['hyphenated names and metadata', 'session-token=DEMO_A; DB-password: DEMO_B&app-secret=DEMO_C; app-secret-length=6', 'session-token=[REDACTED]; DB-password: [REDACTED]&app-secret=[REDACTED]; app-secret-length=6'],
  ['parenthesized passwords preserve neighbors', 'password=(DEMO_VALUE); password=DEMO_A(DEMO_B)&ok=1', 'password=[REDACTED]; password=[REDACTED]&ok=1'],
  ['nested parentheses and surrounding prose', 'failed (db-password=DEMO_A((DEMO_B))DEMO_C). password=(DEMO_D)!', 'failed (db-password=[REDACTED]). password=[REDACTED]!'],
  ['unclosed password group stops at the separator', 'password=DEMO_A(DEMO_B; token=DEMO_C', 'password=[REDACTED]; token=[REDACTED]'],
  ['scheme assignment keeps the whole password private', 'Bearer password=(DEMO_A)DEMO_B, ok=1', 'Bearer password=[REDACTED], ok=1'],
  ['mixed-case scheme in assignments', `token=bEaReR\tDEMO_A; "authorization":"BEARER DEMO_B"`, `token=bEaReR\t[REDACTED]; "authorization":"BEARER [REDACTED]"`],
  ['assignment is not a padded scheme token', 'Bearer password=DEMO_P', 'Bearer password=[REDACTED]'],
  ['compound assignment versus padded Bearer', 'Bearer session_token= DEMO_A; Bearer DEMO_TOKEN=; ok=1', 'Bearer session_token= [REDACTED]; Bearer [REDACTED]; ok=1'],
  ['padded Bearer preserves a neighboring counter', 'Bearer DEMO_SECRET= tokenCount=2', 'Bearer [REDACTED] tokenCount=2'],
  ['explicit assignments after Bearer keep composite values private', 'Bearer password= DEMO_A=DEMO_B; Bearer session_token= DEMO_C:DEMO_D', 'Bearer password= [REDACTED]; Bearer session_token= [REDACTED]'],
  ['exact-name padding with no value', 'Bearer PGPASSWORD=; label=DEMO_KEEP', 'Bearer [REDACTED]; label=DEMO_KEEP'],
  ['exact-name padding before a counter', 'Bearer PGPASSWORD= tokenCount=2', 'Bearer [REDACTED] tokenCount=2'],
  ['compound-name padding before a colon counter', 'Bearer DEMO_TOKEN= tokenCount:2', 'Bearer [REDACTED] tokenCount:2'],
  ['closing quote belongs to the padded token', '"Bearer DEMO_TOKEN="', '"Bearer [REDACTED]"'],
  ['closing quotes keep serialized neighbors', '{"note":"Bearer DEMO_TOKEN=","label":"DEMO_KEEP"}', '{"note":"Bearer [REDACTED]","label":"DEMO_KEEP"}'],
  ['escaped wrapper keeps the following field', String.raw`\"Bearer DEMO_TOKEN=\", label=DEMO_KEEP`, String.raw`\"Bearer [REDACTED]\", label=DEMO_KEEP`],
  ['compound value with an embedded equals sign', 'Bearer session_token= DEMO_A=DEMO_B', 'Bearer session_token= [REDACTED]'],
  ['compound value starting with equals', 'Bearer session_token==DEMO_VALUE', 'Bearer session_token=[REDACTED]'],
  ['multiple padding characters without a value', 'Bearer session_token==; ok=1 Bearer PGPASSWORD===', 'Bearer [REDACTED]; ok=1 Bearer [REDACTED]'],
  ['neighboring fields are processed separately', 'Bearer DEMO_TOKEN= ok=1; Bearer PGPASSWORD= password=DEMO_A', 'Bearer [REDACTED] ok=1; Bearer [REDACTED] password=[REDACTED]'],
  ['metadata words do not match substrings in composite values', 'Bearer session_token= DEMO_ACCOUNT=DEMO_B', 'Bearer session_token= [REDACTED]'],
  ['quoted assignments after a scheme', String.raw`Bearer session_token="DEMO_A\"B"; Bearer PGPASSWORD= 'DEMO_C'`, `Bearer session_token="[REDACTED]"; Bearer PGPASSWORD= '[REDACTED]'`],
  ['environment and compound names', 'PGPASSWORD=DEMO_A&session_token=DEMO_B; DB_PASSWORD="DEMO_C"; service_api_secret: DEMO_D', 'PGPASSWORD=[REDACTED]&session_token=[REDACTED]; DB_PASSWORD="[REDACTED]"; service_api_secret: [REDACTED]'],
  ['multiline separator in serialized JSON', '{"password":\n "DEMO_A"}', '{"password":\n "[REDACTED]"}'],
  ['bounded key names and neighboring data', 'refresh_token=DEMO_R&device_code=DEMO_D&user_code=DEMO_U; client_secret: DEMO_C, token=DEMO_T password=DEMO_P code=DEMO_K tokenCount=1', 'refresh_token=[REDACTED]&device_code=[REDACTED]&user_code=[REDACTED]; client_secret: [REDACTED], token=[REDACTED] password=[REDACTED] code=[REDACTED] tokenCount=1'],
  ['escaped quote and backslash pairs', String.raw`"password": "DEMO_\"A\\", 'token'='DEMO_\'B' ok=1`, `"password": "[REDACTED]", 'token'='[REDACTED]' ok=1`],
  ['escaped serialized quotes', String.raw`{\"client_secret\":\"DEMO_A\\\"B\",\"ok\":true}`, String.raw`{\"client_secret\":\"[REDACTED]\",\"ok\":true}`],
  ['unterminated value through EOF', 'password="DEMO_A\\" DEMO_B\nDEMO_C\\', 'password="[REDACTED]'],
  ['bare code status exception is narrow', 'code=99 code=600 code=1234 user_code=200 code="DEMO_C"', 'code=[REDACTED] code=[REDACTED] code=[REDACTED] user_code=[REDACTED] code="[REDACTED]"'],
  ['host cookie values stop before following cookies', 'Cookie: __Host-demo_session=DEMO_A&DEMO_B==; mode=DEMO_KEEP; __Host-sample_auth=DEMO_C; Secure', 'Cookie: __Host-demo_session=[REDACTED]; mode=DEMO_KEEP; __Host-sample_auth=[REDACTED]; Secure'],
  ['quoted cookie and surrounding serialized text', '__Host-demo_session="DEMO_A"; {"note":"__Host-demo_auth=DEMO_B"}', '__Host-demo_session="[REDACTED]"; {"note":"__Host-demo_auth=[REDACTED]"}'],
  ['quoted assignments keep quotes and scheme', `accessTokenValue="DEMO_DOUBLE" authorizationHeader='Bearer DEMO_SINGLE' tokenCount="2"`, `accessTokenValue="[REDACTED]" authorizationHeader='Bearer [REDACTED]' tokenCount="2"`],
  ['unquoted assignment keeps scheme', 'Authorization: Basic DEMO_BASIC_VALUE\nnext', 'Authorization: Basic [REDACTED]\nnext'],
  ['delimiters are preserved', 'a=1&accessTokenValue=DEMO_A&b=2,accessTokenValue = DEMO_B,\taccessTokenValue:DEMO_C)', 'a=1&accessTokenValue=[REDACTED]&b=2,accessTokenValue = [REDACTED],\taccessTokenValue:[REDACTED])'],
  ['acronym-to-word boundaries in text', 'HTTPAuthorizationHeader=Bearer DEMO_TEXT_A; APIAccessTokenValue=DEMO_TEXT_B', 'HTTPAuthorizationHeader=Bearer [REDACTED]; APIAccessTokenValue=[REDACTED]'],
  ['separator styles', 'ACCESS_TOKEN=DEMO_SNAKE proxy-authorization=DEMO_KEBAB', 'ACCESS_TOKEN=[REDACTED] proxy-authorization=[REDACTED]'],
  [
    'serialized JSON is redacted as text',
    '{"accessTokenValue":"DEMO_SERIAL","privateKeyPem":"-----BEGIN PRIVATE KEY-----\\nDEMO_PEM\\n-----END PRIVATE KEY-----","note":"Bearer DEMO_NESTED_1","tokenCount":2}',
    '{"accessTokenValue":"[REDACTED]","privateKeyPem":"[REDACTED]","note":"Bearer [REDACTED]","tokenCount":2}',
  ],
];

const NEAR_MISSES: readonly string[] = [
  'tokenCount=2; accessTokenCount=4; privateKeyPemLength=3; authorizationHeaderCount=1',
  'the Bearer of good news; Basic plan; Bearer short1',
  'Basic DEMO.ab; Bearer DEMO_A.; Bearer .DEMO_A; Bearer DEMO_AA; Bearer dem.oo',
  'session-token-count=2; db-password-status=DEMO_OK; app-secret-label=DEMO_KEEP',
  'keyPrivate=DEMO_SWAPPED tokenAccess=DEMO_SWAPPED privateKeys=2',
  '-----BEGIN DEMO BLOCK-----\nDEMO_BODY\n-----END OTHER BLOCK-----',
  '-----BEGIN demo-----\nDEMO_BODY\n-----END demo-----',
  'ghp_DEMODEMODEMODEM github_pat_DEMO_DEMO_DEMO_DEMO xghp_DEMODEMODEMODEMO gho_DEMODEMODEMODEMO_ ghx_DEMODEMODEMODEMO',
  'BEARER DEMO_A; Basic demodemo; notBearer DEMO_NEXT',
  'code=100 code: 599 "code":"404" status_code=DEMO_OK errorCode=DEMO_OK passWordCount=1 token_type=DEMO_OK',
  'PGPASSWORD_FILE=DEMO_PATH; mypassword=DEMO_KEEP; session_token_count=3; db_password_status=DEMO_OK; app_secret_length=6',
  '__Host-demo_BAD=DEMO_A; __Host-demo_a2=DEMO_B; __host-demo_session=DEMO_C; other__Host-demo_auth=DEMO_D',
  'plain DEMO_TEXT with no credentials',
];

describe('C-01 redactText', () => {
  for (const [name, input, expected] of TEXT_CASES) {
    test(name, () => {
      assert.equal(redactText(input), expected);
      assert.equal(redactText(expected), expected, 'not idempotent');
      checkRedaction(redactJSON, input, expected);
    });
  }
  for (const input of NEAR_MISSES) {
    test(`near-miss is preserved: ${JSON.stringify(input.slice(0, 40))}`, () => assert.equal(redactText(input), input));
  }
  test('already redacted text is unchanged', () => {
    for (const text of [MASK, 'accessTokenValue=[REDACTED]', 'Bearer [REDACTED]', 'accessTokenValue="[REDACTED]"']) assert.equal(redactText(text), text);
  });
});

describe('C-01 redactText options', () => {
  test('literal overlaps do not split a parenthesized assignment', () => {
    assert.equal(redactText('password=DEMO_A(DEMO_B); ok=1', { exactSecrets: ['DEMO_B'] }), `password=${MASK}; ok=1`);
  });

  test('only the validated snapshot of each literal is used', () => {
    let reads = 0;
    const exactSecrets = ['DEMO_A'];
    Object.defineProperty(exactSecrets, 0, { get: () => ++reads === 1 ? 'DEMO_A' : 'DEMO_B' });
    assert.equal(redactText('DEMO_A DEMO_B', { exactSecrets }), `${MASK} DEMO_B`);
    assert.equal(reads, 1);
  });

  test('a dense run of overlapping matches keeps adjacent independent masks', () => {
    const text = 'DEMO_A'.repeat(10_000) + 'DEMO_B';
    assert.equal(redactText(text, { exactSecrets: ['DEMO_ADEMO_A', 'DEMO_B'] }), `${MASK}${MASK}`);
  });

  test('literal matches include punctuation, adjacent repeats, duplicates and overlaps in either order', () => {
    const input = 'DEMO_.*$DEMO_.*$ DEMO_ADEMO_ADEMO_A DEMO_X; tokenCount=2';
    const exactSecrets = ['DEMO_.*$', 'DEMO_ADEMO_A', 'DEMO_A', 'DEMO_.*$'];
    for (const list of [exactSecrets, exactSecrets.toReversed()]) {
      assert.equal(redactText(input, { exactSecrets: Object.freeze(list) }),
        `${MASK}${MASK} ${MASK} DEMO_X; tokenCount=2`);
    }
    assert.equal(redactText('DEMO_ADEMO_BDEMO_C', { exactSecrets: ['DEMO_ADEMO_B', 'DEMO_BDEMO_C'] }), MASK);
  });

  test('literal spans cannot interrupt or leave fragments beside detector matches', () => {
    const input = 'DEMO_A password=DEMO_B; Bearer DEMO_HEADER; service_api_token=DEMO_C; tokenCount=2';
    const exactSecrets = ['DEMO_A password=DEMO_', 'DEMO_HE', 'DEMO_C;'];
    assert.equal(redactText(input, { exactSecrets }), `${MASK}; Bearer ${MASK}; service_api_token=${MASK} tokenCount=2`);
    assert.equal(redactText(input, { exactSecrets: [] }), redactText(input));
    assert.equal(redactText('DEMO_A'), 'DEMO_A');
  });

  test('literal matches use original offsets across private and public PEM replacements', () => {
    const start = '-----BEGIN PUBLIC KEY-----';
    const text = `DEMO_A${PEM} DEMO_B${start}\nDEMO_C\n-----END PUBLIC KEY----- DEMO_D password=DEMO_E`;
    const exactSecrets = ['DEMO_A-----BEGIN', `DEMO_B${start}`, 'DEMO_D'];
    assert.equal(redactText(text, { exactSecrets }), `${MASK} ${MASK} ${MASK} password=${MASK}`);
  });

  test('UTF-16 limit is inclusive, opt-in and enforced before consulting literals', () => {
    const boundary = 'DEMO_'.padEnd(16_382, 'A') + '\u{1F600}';
    const options = { maxInputLength: 16_384 };
    assert.equal(redactText(boundary, options), boundary);
    assert.equal(redactText(boundary + 'A'), boundary + 'A');
    assert.equal(redactText('', { maxInputLength: 0 }), '');
    assert.throws(() => redactText(boundary + 'A', {
      ...options,
      get exactSecrets(): string[] { throw new Error('unexpected literal access'); },
    }), { name: 'RedactionLimitError', message: 'Input exceeds maxInputLength' });
    assert.throws(() => redactText('password=DEMO_A', { maxInputLength: 1 }), RedactionLimitError);
  });

  test('invalid options fail without interpolating values', () => {
    for (const maxInputLength of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => redactText('DEMO_A', { maxInputLength }), {
        name: 'RangeError', message: 'maxInputLength must be a non-negative safe integer',
      });
    }
    for (const short of ['', 'DEMO_A'.slice(0, 3)]) {
      const options = { exactSecrets: ['DEMO_A', short] };
      const error = { name: 'TypeError', message: 'exactSecrets must contain strings of at least 4 UTF-16 code units' };
      assert.throws(() => redactText('DEMO_A', options), error);
      assert.throws(() => redactJSON(null, options), error);
    }
    assert.equal(redactText('DEMO_A', { exactSecrets: ['DEMO_A'.slice(0, 4)] }), `${MASK}_A`);
  });

  test('escaped values in serialized text and decoded fields keep the neighboring counter', () => {
    for (const key of ['PGPASSWORD', 'session_token', 'db_password', 'service_api_secret']) {
      for (const value of ['DEMO_A"DEMO_B', 'DEMO_A\\', 'DEMO_A\nDEMO_B', 'DEMO_A\\nDEMO_B']) {
        const input = { [key]: value, tokenCount: 2 };
        const expected = { [key]: MASK, tokenCount: 2 };
        checkRedaction(redactJSON, input, expected);
        for (const serialize of [JSON.stringify, (v: JsonValue) => JSON.stringify(JSON.stringify(v))]) {
          const text = serialize(input);
          assert.equal(redactText(text), serialize(expected));
          assert.equal(redactText(text, { exactSecrets: ['DEMO_A'], maxInputLength: 16_384 }), serialize(expected));
        }
      }
    }
  });
});

describe('C-01 redactJSON', () => {
  test('exact keys and values are masked, but original names determine field sensitivity', () => {
    const options = { exactSecrets: ['DEMO_A', 'DEMO_B', 'DEMO_ADEMO_A'] };
    checkRedaction((value) => redactJSON(value, options), {
      DEMO_A_password: { nested: 'DEMO_KEEP' }, DEMO_B_key: ['DEMO_ADEMO_ADEMO_A', 'DEMO_B; Bearer DEMO_HEADER'],
      label: 'DEMO_KEEP', tokenCount: 2,
    }, {
      '[REDACTED]_password': MASK, '[REDACTED]_key': [MASK, `${MASK}; Bearer ${MASK}`],
      label: 'DEMO_KEEP', tokenCount: 2,
    });
    assert.equal(redactJSON('DEMO_A', options), MASK);
  });

  test('key collisions fail without disclosing either key or overwriting an existing marker', () => {
    for (const other of ['DEMO_B', MASK]) {
      assert.throws(() => redactJSON([{ DEMO_A: 1, [other]: 2 }], { exactSecrets: ['DEMO_A', 'DEMO_B'] }),
        { name: 'TypeError', message: 'Redacted JSON keys collide' });
    }
  });

  test('aggregate length includes keys and original masked subtrees; depth counts edges from the root', () => {
    const value = { password: ['DEMO_A\u{1F600}'], tokenCount: 2 };
    const maxInputLength = 'passwordtokenCountDEMO_A\u{1F600}'.length;
    assert.deepEqual(redactJSON(value, { maxInputLength, maxDepth: 2 }), { password: MASK, tokenCount: 2 });
    assert.throws(() => redactJSON(value, { maxInputLength: maxInputLength - 1, exactSecrets: [''] }),
      { name: 'RedactionLimitError', message: 'Input exceeds maxInputLength' });
    assert.throws(() => redactJSON(value, { maxDepth: 1 }), { name: 'RedactionLimitError', message: 'Input exceeds maxDepth' });
    assert.equal(redactJSON(null, { maxDepth: 0, maxInputLength: 0 }), null);
    assert.throws(() => redactJSON([null], { maxDepth: 0 }), RedactionLimitError);
    assert.throws(() => redactJSON(null, { maxDepth: -1 }), { name: 'RangeError' });
    let nested: JsonValue = 'DEMO_A';
    for (let i = 0; i < 20_000; i++) nested = i % 2 ? [nested] : { label: nested };
    assert.throws(() => redactJSON(nested, { maxDepth: 100 }), RedactionLimitError);
    let result = redactJSON(nested, { maxDepth: 20_000, exactSecrets: ['DEMO_A'] });
    for (let i = 0; i < 20_000; i++) {
      assert.ok(result !== null && typeof result === 'object');
      result = Array.isArray(result) ? result[0] : result.label;
    }
    assert.equal(result, MASK);
  });

  test('preflight stops before reading children when depth or the first key already exceeds the limit', () => {
    const unread = () => { throw new Error('unexpected child access'); };
    const object = Object.defineProperty({}, 'DEMO_KEY', { enumerable: true, get: unread });
    const array = Object.defineProperty([null], 0, { get: unread });
    assert.throws(() => redactJSON(array, { maxDepth: 0 }), RedactionLimitError);
    assert.throws(() => redactJSON(object, { maxDepth: 0 }), RedactionLimitError);
    assert.throws(() => redactJSON(object, { maxInputLength: 0 }), RedactionLimitError);
    const values = Object.defineProperty(['DEMO_A', null], 1, { get: unread });
    assert.throws(() => redactJSON(values, { maxInputLength: 0 }), RedactionLimitError);
  });

  test('environment and compound fields mask whole values but preserve unrelated keys', () => {
    checkRedaction(redactJSON, {
      pgpassword: 'DEMO_A', SESSION_TOKEN: ['DEMO_B'], db_password: { nested: 'DEMO_C' }, service_api_secret: null,
      otherpgpassword: 'DEMO_KEEP', session_token_count: 2, db_password_status: 'DEMO_OK', app_secret_length: 6,
    }, {
      pgpassword: MASK, SESSION_TOKEN: MASK, db_password: MASK, service_api_secret: MASK,
      otherpgpassword: 'DEMO_KEEP', session_token_count: 2, db_password_status: 'DEMO_OK', app_secret_length: 6,
    });
  });

  test('hyphenated suffixes and exact host cookie names mask whole fields only', () => {
    const clean = {
      'session-token-count': 3, 'db-password-hint': 'DEMO_KEEP', 'app-secret-status': 'DEMO_OK',
      '__Host-demo_theme': 'DEMO_KEEP', '__Host-Demo_session': 'DEMO_KEEP', '__Host-demo_signin_label': 'DEMO_KEEP',
      'other__Host-demo_session': 'DEMO_KEEP', '__host-demo_signin': 'DEMO_KEEP',
    };
    checkRedaction(redactJSON, {
      ...clean, 'session-token': 'DEMO_A', 'DB-PASSWORD': ['DEMO_B'], 'app-secret': null,
      '__Host-demo_session': 'DEMO_C', '__Host-sample_signin': { value: 'DEMO_D' },
    }, {
      ...clean, 'session-token': MASK, 'DB-PASSWORD': MASK, 'app-secret': MASK,
      '__Host-demo_session': MASK, '__Host-sample_signin': MASK,
    });
  });

  test('sensitive names mask whole values without broadening code or token counters', () => {
    checkRedaction(redactJSON, {
      refresh_token: ['DEMO_A'], device_code: 200, user_code: null, client_secret: { nested: 'DEMO_B' },
      password: false, TOKEN: 'DEMO_C', code: 'DEMO_D', statusCode: 'DEMO_OK', tokenCount: 1,
      statuses: [{ code: 200 }, { code: '404' }, { code: 600 }],
    }, {
      refresh_token: MASK, device_code: MASK, user_code: MASK, client_secret: MASK,
      password: MASK, TOKEN: MASK, code: MASK, statusCode: 'DEMO_OK', tokenCount: 1,
      statuses: [{ code: 200 }, { code: '404' }, { code: MASK }],
    });
  });

  test('design tree: whole-field regressions with harmless neighbors', () => checkRedaction(redactJSON, DESIGN_TREE, DESIGN_TREE_EXPECTED));

  test('root string is redacted like redactText', () => {
    assert.equal(redactJSON(DESIGN_TEXT), redactText(DESIGN_TEXT));
    checkRedaction(redactJSON, DESIGN_TEXT, DESIGN_TEXT_EXPECTED);
  });

  test('a serialized JSON string stays a string and is not parsed', () => {
    const serialized = '{"accessTokenValue":"DEMO_SERIAL","tokenCount":2}';
    const result = redactJSON(serialized);
    assert.equal(typeof result, 'string');
    assert.equal(result, '{"accessTokenValue":"[REDACTED]","tokenCount":2}');
  });

  test('issue #2: acronym-prefixed fields are replaced entirely with exact key spelling', () => {
    checkRedaction(redactJSON, ACRONYM_INPUT, ACRONYM_EXPECTED);
    assert.deepEqual(Object.keys(redactJSON(ACRONYM_INPUT) as object), Object.keys(ACRONYM_INPUT as object));
  });

  test('issue #2 clean control is unchanged', () => checkRedaction(redactJSON, { tokenCount: 3 }, { tokenCount: 3 }));

  test('acronym-to-word boundaries are recognized generally', () => {
    const input: JsonValue = {
      XMLAccessTokenValue: 'DEMO_1', OAuth2AccessToken: 'DEMO_2', JWTPrivateKey: 'DEMO_3', ProxyAuthorization: 'DEMO_4',
      access_token: 'DEMO_5', 'X-Private-Key-Pem': 'DEMO_6',
      HTTPTokenCount: 1, APIAccessTokenCount: 2, privateKeyPemLength: 3, authorizationHeaderCount: 4, keyPrivate: 'DEMO_7',
    };
    const expected: JsonValue = {
      ...input, XMLAccessTokenValue: MASK, OAuth2AccessToken: MASK, JWTPrivateKey: MASK, ProxyAuthorization: MASK, access_token: MASK, 'X-Private-Key-Pem': MASK,
    };
    checkRedaction(redactJSON, input, expected);
  });

  test('a matched field replaces any value type and takes precedence over traversal', () => {
    checkRedaction(
      redactJSON,
      { accessTokenValue: { nested: 'DEMO_N' }, privateKeyPem: ['DEMO_A'], authorizationHeader: 7, other: { accessTokenValue: null } },
      { accessTokenValue: MASK, privateKeyPem: MASK, authorizationHeader: MASK, other: { accessTokenValue: MASK } },
    );
  });

  test('nested strings, arrays, and scalars keep order and unrelated values', () => {
    checkRedaction(
      redactJSON,
      [{ log: 'step accessTokenValue=DEMO_STEP done', ok: true, n: null }, 'Bearer DEMO_ARRAY_1', 1.5, ['DEMO_B', { label: 'DEMO_C' }]],
      [{ log: 'step accessTokenValue=[REDACTED] done', ok: true, n: null }, 'Bearer [REDACTED]', 1.5, ['DEMO_B', { label: 'DEMO_C' }]],
    );
  });

  test('scalars and empty containers are returned as equal values', () => {
    for (const value of [null, true, 0, '', [], {}] as JsonValue[]) checkRedaction(redactJSON, value, deepCopy(value));
  });

  test('a __proto__ key stays an own data property', () => {
    const input = JSON.parse('{"__proto__":{"accessTokenValue":"DEMO_P"},"label":"DEMO_L"}') as JsonValue;
    const result = redactJSON(input) as Record<string, JsonValue>;
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
    assert.ok(Object.hasOwn(result, '__proto__'));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), JSON.parse('{"__proto__":{"accessTokenValue":"[REDACTED]"},"label":"DEMO_L"}'));
  });

  test('results are deterministic', () => assert.deepStrictEqual(redactJSON(DESIGN_TREE), redactJSON(DESIGN_TREE)));
});

describe('C-01 negative variants fail the contract assertions', () => {
  const variants: readonly (readonly [string, Redact])[] = [
    ['omits a mask', (value) => {
      const result = redactJSON(value) as { entries: Record<string, JsonValue>[] };
      (result.entries[0] as Record<string, JsonValue>).accessTokenValue = 'DEMO_TOKEN';
      return result;
    }],
    ['masks only part of a selected field', (value) => {
      const result = redactJSON(value) as { entries: Record<string, JsonValue>[] };
      (result.entries[0] as Record<string, JsonValue>).authorizationHeader = 'Bearer [REDACTED]';
      return result;
    }],
    ['mutates the input', (value) => {
      const result = redactJSON(value);
      ((value as { entries: Record<string, JsonValue>[] }).entries[1] as Record<string, JsonValue>).label = 'DEMO_CHANGED';
      return result;
    }],
    ['shares a nested container', (value) => {
      const result = redactJSON(value) as { entries: JsonValue[] };
      result.entries[1] = (value as { entries: JsonValue[] }).entries[1] as JsonValue;
      return result;
    }],
  ];
  for (const [name, variant] of variants) {
    test(`tree variant that ${name} is rejected`, () => assert.throws(() => checkRedaction(variant, deepCopy(DESIGN_TREE), DESIGN_TREE_EXPECTED), assert.AssertionError));
  }
  test('text variant that removes the embedded scheme is rejected', () => {
    const variant: Redact = (value) => (redactJSON(value) as string).replace('Bearer [REDACTED]', MASK);
    assert.throws(() => checkRedaction(variant, DESIGN_TEXT, DESIGN_TEXT_EXPECTED), assert.AssertionError);
  });
  test('non-idempotent variant is rejected', () => {
    const variant: Redact = (value) => (value === DESIGN_TEXT_EXPECTED ? `${DESIGN_TEXT_EXPECTED};` : redactJSON(value));
    assert.throws(() => checkRedaction(variant, DESIGN_TEXT, DESIGN_TEXT_EXPECTED), assert.AssertionError);
  });
});
