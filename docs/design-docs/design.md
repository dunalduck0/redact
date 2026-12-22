# redact design

See the [active execution plan](../exec-plans/active/plan.md) for current execution and enforcement. See [verification](../verification.md) for executable expectations.

## Use the standalone Redactor

A consumer passes a string or JSON tree to Redactor and receives the result in the same call, before displaying, logging, or sharing it: consumer → Redactor → returned value. The library does no I/O, uses no ambient configuration or runtime dependencies, never imports benchmark modules or loads fixtures, and needs no corpus.

```ts
interface RedactTextOptions {
  readonly exactSecrets?: readonly string[];
  readonly maxInputLength?: number;
}
interface RedactJSONOptions extends RedactTextOptions { readonly maxDepth?: number }
class RedactionLimitError extends RangeError {}
redactText(text: string, options?: RedactTextOptions): string
redactJSON(value: JsonValue, options?: RedactJSONOptions): JsonValue
```

Use `redactText` for plain strings. `redactJSON` accepts an already decoded JSON value, including a root string (redacted as text, like `redactText`); it never parses serialized JSON, so a string containing JSON text is treated as plain text. Both functions also declare unary overloads for direct callback use such as `strings.map(redactText)` and `values.map(redactJSON)`.

### Plain text

Both options are local to a single call. Omitting them preserves the default detector, including its use in the benchmark.

- `maxInputLength` compares the original string's UTF-16 `length` with a non-negative safe integer. Limits are inclusive and unset by default. Invalid limits throw `RangeError`; exceeded limits throw the distinct exported `RedactionLimitError` before reading literals or matching. Errors contain neither input nor secrets and return no partial value. Withholding and logging are caller decisions.
- `exactSecrets` is an array of strings of at least four UTF-16 code units. Reject shorter entries (including empty strings), non-strings and non-arrays with `TypeError` to avoid accidental mass masking. Match literally and case-sensitively on the original input, without normalization, escape decoding, or regular expressions. Combine all repeated, nested and overlapping matches with normal detector spans; each overlapping group produces one mask, while adjacent groups remain distinct. An explicit literal may cover a name, separator or other normally preserved text. Replacement text is not searched in the same call. The default idempotency guarantee does not extend to arbitrary caller literals that match the marker or newly formed text, or a second call whose expanded input exceeds its cap.

Before:

```text
sent Bearer DEMO_HEADER; accessTokenValue=DEMO_ONE; accessTokenValue=DEMO_TWO; tokenCount=2
```

After:

```text
sent Bearer [REDACTED]; accessTokenValue=[REDACTED]; accessTokenValue=[REDACTED]; tokenCount=2
```

Redactor replaces each matching span, including repeated occurrences, with `[REDACTED]`. It keeps surrounding text, assignment names, separators, quote delimiters, and embedded authorization schemes.

- **PEM:** Mask complete blocks, including armor, with matching uppercase letter/space labels (including `PUBLIC KEY` and `CERTIFICATE`). Labels are not proof of content. A private-key opener, including typed private keys, without its matching end masks through end of text. Other incomplete blocks are not selected as blocks.
- **GitHub:** At word boundaries, mask the whole case-sensitive `gh[pousr]_` plus at least 16 ASCII alphanumerics, or `github_pat_` plus at least 20 ASCII alphanumerics or underscores.
- **Authorization:** Standalone `Bearer` is case-insensitive and accepts whitespace followed by ASCII alphanumerics or `._~+/-` with optional trailing `=` padding. Preserve the original scheme and whitespace. Require at least eight characters including padding, or exactly seven with a dot between two non-dot, non-padding token characters (for example `DEMO.ab`). Other short credentials can remain visible and longer prose words can be masked. Standalone `Basic`/`basic` still requires a space or tab and a token of at least eight characters with something other than lowercase letters. Sensitive assignments do not require this minimum.
- **Names:** Retain the existing word-based `authorization`, `private key`, and `access token` phrases, including `access_token`, with optional prefix words and only `header`, `pem`, or `value` qualifiers. Also match the exact names `device_code`, `user_code`, `PGPASSWORD`, `password`, `token`, and `code` case-insensitively. Bare `code` excludes three-digit HTTP status values `100` through `599` (numbers or exact decimal strings). This can miss three-digit secrets and mask unrelated codes.
- **Compound names:** Match a final `token`, `password`, or `secret` preceded by `_` or `-`, case-insensitively, on identifiers starting with an ASCII letter and containing only ASCII letters, digits, underscores, or hyphens. Examples include `session-token`, `refresh_token`, `db-password`, and `client_secret`. This can mask non-credential tokens. `PGPASSWORD` is an exact exception, not a general `password` substring rule. `statusCode`, `tokenCount`, `passwordHint`, `session_token_count`, `session-token-count`, and `PGPASSWORD_FILE` do not match.
- **Assignments:** Accept `:` or `=` and optional single or double quotes. Quoted values support escaped quotes, one layer of backslash-quoted delimiters, and masking through end of text if unclosed. An unterminated value can therefore hide subsequent text. Unquoted values stop at whitespace or common delimiters such as `;`, `,`, or `&`.
- **Unquoted passwords:** Include parenthesized groups and any following value characters in one mask, including nested groups. An unmatched opening parenthesis does not extend the value past the usual field separators. A closing parenthesis outside a group and sentence punctuation (`.`, `!`, `?`) immediately after a final group stay visible. For example, `failed (password=DEMO_A(DEMO_B)).` becomes `failed (password=[REDACTED]).` Quote values containing ambiguous punctuation or separators.
- **Assignment or padding:** After a standalone scheme, try the first `=` of a sensitive identifier as a separator. Prefer the assignment if its value extends beyond the padding, even if it starts with `=` or contains `=` or `:`. Otherwise apply the standalone scheme rule to the entire padded token. A matching quote around the scheme closes the token. A whitespace-separated field with `:` or `=` starts a neighbor if its name is sensitive or its last identifier word is `count`, `length`, `status`, `label`, or `ok`. Thus `Bearer PGPASSWORD= tokenCount:2` keeps the counter, while `Bearer session_token= DEMO_A=DEMO_B` masks the composite value. This is ambiguous: an unrecognized neighbor can be masked as a value, or a value resembling a metadata field can be preserved. Quote assignment values or separate fields with `;` to disambiguate.
- **Cookies:** Mask values of case-sensitive `__Host-<lowercase>_<lowercase>=` names with two nonempty ASCII letter runs. Preserve the name and following semicolon-separated cookies. This heuristic can include non-session cookies and excludes other naming styles.

### JSON trees

Before:

```json
{
  "entries": [
    {
      "authorizationHeader": "Bearer DEMO_HEADER",
      "privateKeyPem": "DEMO_KEY",
      "accessTokenValue": "DEMO_TOKEN",
      "tokenCount": 2,
      "label": "DEMO_FIRST"
    },
    { "label": "DEMO_SECOND" }
  ]
}
```

After:

```json
{
  "entries": [
    {
      "authorizationHeader": "[REDACTED]",
      "privateKeyPem": "[REDACTED]",
      "accessTokenValue": "[REDACTED]",
      "tokenCount": 2,
      "label": "DEMO_FIRST"
    },
    { "label": "DEMO_SECOND" }
  ]
}
```

The same sensitive names and bare `code` exception apply to original decoded field names. For host cookies, match only the exact case-sensitive keys `__Host-<lowercase>_session` and `__Host-<lowercase>_signin`, with one or more lowercase ASCII letters in the variable part, regardless of value length. Unlike the broader cookie assignment rule in text, this leaves settings such as `__Host-demo_theme` alone.

A matched field takes precedence over text matching or traversal inside its value. Redactor replaces the whole value with `[REDACTED]`, including any scheme. Only explicit literals can change keys. Two keys producing the same name in one object throw `TypeError` without disclosing the keys. String values use the same rules as text. Redactor leaves unrelated values and array order intact, never mutates the input or shares result containers with it, and is deterministic and idempotent by default.

For JSON, `maxInputLength` totals the UTF-16 lengths of all string values and object keys, not the serialized size, structural characters, numbers or other primitives. `maxDepth` counts edges from the root (depth zero) to any value, including array elements. Both limits apply to the whole original tree, even under sensitive fields, before any redaction.

`redactJSON` assumes a finite JSON tree: strings, finite numbers, booleans, null, dense arrays, and plain objects with enumerable string data keys. Cycles, accessors, sparse arrays, custom instances, and other non-JSON values are outside the contract. Object key order is irrelevant; array order and string content are exact. Detection is not comprehensive. Redactor does not automatically intercept logging or guarantee that a result is safe to disclose. No consumer projects or integrations are in scope.

Source is native, erasable TypeScript run directly by Node.js 22.18+ (22.x line) or Node.js 24+ (not 23.x) as ESM, with explicit `.ts` imports, no build step, and no automatic type-checking. For distribution only, the isolated checks harness compiles `redact.ts` to `redact.js` and `redact.d.ts`, with a package-root ESM export, MIT terms and README. The [versioned tarball](../../README.md#install-the-release-asset) needs no install scripts, TypeScript source loader or development dependencies.

## Target layout

```text
redact.ts                      Public redaction logic; no I/O
benchmark/
  cases.ts                     Case schema and boundary validation
  cases/                       Independent JSON case files
  score.ts                     Pure scoring and aggregation
  run.ts                       Benchmark entry and detector adapter
checks/
  architecture.ts              Architecture linter entry point
  gate.ts                      Required PR gate entry point and benchmark evaluation
  pack.ts                      Distribution build and isolated installation check
  *.test.ts                    Structural and behavioral suites with fixtures
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Redactor | `redact.ts` | BenchmarkRunner | Exports `JsonValue`, `RedactTextOptions`, `RedactJSONOptions`, `RedactionLimitError`, `redactText(text: string, options?: RedactTextOptions): string`, and `redactJSON(value: JsonValue, options?: RedactJSONOptions): JsonValue` (decoded JSON value, including a root string; no parsing of serialized JSON). Synchronous and deterministic, idempotent by default. See [text](#plain-text) and [JSON](#json-trees) options and errors. Returns redacted values without mutating input or sharing mutable containers with it. Invalid non-JSON input is outside the typed library contract. |
| C-02 | Cases | `benchmark/cases.ts` | Scorer, BenchmarkRunner | `parseCases(raw: unknown): readonly Case[]` validates the complete decoded corpus without I/O and exports `Case` and `Target` types. `assertJson(value: unknown): void` rejects non-JSON values at the benchmark boundary. Validation errors identify the case or file context (supplied by the caller if decoding fails), offending path or index, and reason. Empty corpus, invalid labels, and inconsistent expectations are errors. |
| C-03 | Scorer | `benchmark/score.ts` | BenchmarkRunner | `scoreCases(observations: readonly Observation[]): Report` consumes validated cases and two JSON outputs per case, and returns case/target results and aggregate numerator/denominator pairs. `Observation` contains the case, first output, and second output. No detector calls, I/O, or mutation. Rejects empty observations and duplicate case IDs rather than producing a misleading report. |
| C-04 | BenchmarkRunner | `benchmark/run.ts` | None | `runBenchmark(cases: readonly Case[], detector: Detector): Report` accepts validated cases and a synchronous candidate shaped as `(input: Parameters<typeof redactJSON>[0]) => ReturnType<typeof redactJSON>`. Each call receives a fresh deep copy; after it returns, BenchmarkRunner verifies no observable mutation of that argument, validates the result as JSON, and immediately takes an independent deep snapshot before any subsequent detector call, including calls for later cases. The second call receives a fresh deep copy of the first snapshot. Only the two snapshots are retained, solely for scoring, so later calls cannot change prior observations. Rejects observable mutation or non-JSON results and surfaces detector exceptions with case ID and invocation. The direct entry reads and decodes local JSON case files, passes the combined corpus to Cases for validation, runs the default Redactor, and on a valid run emits exactly one machine-readable JSON report on stdout (counts plus per-case and per-target results by ID) and exits zero, even if cases fail; pass/fail judgment belongs to the gate (A-04). On read, parse, validation, or execution error, including an empty corpus, it emits a diagnostic, exits nonzero, and does not emit a partial report. Importing the module does not run the benchmark. |

```mermaid
flowchart LR
    subgraph production["Production"]
        Redactor
    end
    subgraph benchmark["Benchmark (required PR gate)"]
        Cases
        Scorer
        BenchmarkRunner
    end
    Scorer --> Cases
    BenchmarkRunner --> Redactor
    BenchmarkRunner --> Cases
    BenchmarkRunner --> Scorer
```

Arrows and the table's allowed importers describe internal component dependencies, from importer to dependency. The Scorer-to-Cases edge is type-only. Consumer calls to the public Redactor API are not internal dependency edges. Checks may import public interfaces for testing; they are outside the component graph and are never imported by its components.

## Benchmark data flow

Within the component graph, only BenchmarkRunner reads and decodes the local JSON case files. Cases validates the complete decoded corpus without I/O. For each case, BenchmarkRunner:

1. Calls the detector on a deep copy of the input, checks for input mutation, validates the result as JSON, and immediately deep-copies the result.
2. Calls the detector on a fresh copy of that first snapshot, repeats the checks, and snapshots the second result before any further call.
3. Gives Scorer the two independent snapshots, never the detector's own objects. Reusing a nested output object cannot change an earlier observation.

Alternate detectors use the same validation, scoring, and denominators. Hand-author only invented, nonfunctional `DEMO_*` examples. Never use real or partially masked credentials, personal details, raw logs, or copied or private material.

Each UTF-8 JSON file contains one case object: `schemaVersion` (initially `1`), stable string `id`, `category` (`authorization`, `private-key`, `access-token`, `mixed`, or `clean`), `input`, `expected`, and `targets`. IDs are unique across the corpus; target IDs are unique within a case. Use stable IDs independent of filename and order. The expected output is independently authored, never generated by a candidate; target labels are authored separately rather than inferred from the expected output. A serialized target is a discriminated union on `kind`. Every target has a nonempty string `id` (unique within its case), `kind` (`"field"` or `"span"`), and `path` (an array of string object keys and nonnegative integer array indices; `[]` means root):

- `field` targets select an existing object member's whole value. They cannot select the root or an array element directly, and they omit `start` and `end`.
- `span` targets additionally require `start` and `end`, both JSON numbers with integer values: zero-based UTF-16 code-unit offsets into the original `input` string at `path`, `start` inclusive and `end` exclusive, with `0 <= start < end <= string.length`. Neither endpoint may split a surrogate pair. Each occurrence gets its own ID.

Targets must not overlap or occur inside a selected field; adjacent spans (one's `end` equal to the next's `start`) are allowed. For the root string input `accessTokenValue=DEMO_ONE; accessTokenValue=DEMO_TWO; tokenCount=2`, the targets are:

```json
[
  { "id": "access-token-1", "kind": "span", "path": [], "start": 17, "end": 25 },
  { "id": "access-token-2", "kind": "span", "path": [], "start": 44, "end": 52 }
]
```

The expected output is `accessTokenValue=[REDACTED]; accessTokenValue=[REDACTED]; tokenCount=2`. Both offsets refer to the original string, not the result of the preceding replacement.

A `clean` case has no targets and has `expected` equal to `input`; every other category has at least one target. A label must select content not already equal to the mask. Validation reconstructs the specified replacements from `input` plus labels and requires exact agreement with the independently authored `expected`. It catches disagreement between labels and expectations, not targets omitted from both. Include root strings, arrays, nested objects, the two-span example, and the three whole-field regressions with harmless neighbors shown above.

## Scoring

Use deep JSON equality. Score the first result for the first three measures below; use the two sequential results for idempotency. A missing, extra, or retyped node is an unintended structural change unless it is a value change at a selected field. Deleting a selected field is both a miss and an unintended structural change. For an absent or retyped ancestor, count the structural change and mark its affected targets uncovered. For strings with no target spans, any change is unintended.

For a string with span targets, align the first output against the expected string using minimum UTF-16 edit distance. Resolve equal-cost steps deterministically from the start: match, substitute, delete, insert. Map the expected mask ranges back to target IDs; an edit to a marker makes its target uncovered, and an edit to protected text is unintended. An insertion strictly inside a marker or at one of its boundaries belongs to that marker (the left marker wins a shared boundary); other insertions are unintended. This convention resolves ambiguous alignment without pretending to recover the detector's edit history. A field target is covered only if its path still exists and its output value is exactly `[REDACTED]`. A partial or wrong replacement never receives target credit.

| Measure | Numerator | Denominator |
|---|---|---|
| Target coverage | Individual targets fully replaced | All individually labeled targets in positive cases |
| False-positive case rate | Clean cases with any change, plus positive cases with one or more unintended changes | All cases; also report clean and positive rates separately using clean cases and positive cases as their respective denominators |
| Exact output | Cases whose first result equals `expected` | All cases, including clean controls |
| Idempotency | Cases whose second result equals their first result | All cases, regardless of exactness or coverage |

Report counts alongside ratios; a zero denominator is `n/a`, not zero or perfect. Do not silently drop execution failures from denominators: errors abort the report. A missed target can be idempotent; a partially masked value can fail coverage and exactness without changing protected data. The report characterizes only its corpus and does not establish general detection performance.

## Required PR gate

The full benchmark is mandatory for every PR, with no path filters or opt-outs. CI runs `node checks/gate.ts`, which runs the architecture check, registered suites, and `node benchmark/run.ts` with the default production Redactor on the entire checked-in corpus. The gate, outside the component graph, compares stable case IDs and per-case target IDs at the PR base and head. A base revision without a corpus has an empty inventory; an unresolvable base fails the gate.

The gate passes only if every condition holds, judged per case and per target, never from totals or ratios:

- The run is valid: the runner exits zero and emits exactly one well-formed report.
- Every base case and its target IDs remain at head. The report matches the head inventory exactly, with each case and each of its targets present once. Added cases cannot compensate for removed or skipped ones.
- Every labeled target is covered.
- Zero false positives: no change to any clean case and no unintended change (collateral edit) in any positive case.
- The first output equals `expected` on every case, including clean controls.
- The second output equals the first on every case.

For a valid report with a regression, the gate exits nonzero and names the criterion, case ID, and any affected target IDs. For an empty or invalid corpus, execution error, nonzero runner exit, or missing or malformed report, the gate exits nonzero with a diagnostic and accepts no partial results. Neither incremental checks nor alternate detectors can satisfy this requirement.

## Invariants

- **A-01 Dependency and layout:** Only the four component paths above own executable library/benchmark code. Every project import (including type imports) must resolve to the owning path along a diagram edge, with the stated type-only limit. No cycles, deep imports, re-exports, dynamic loading, or third-party imports. JSON case files are data, not modules.
- **A-02 Boundary parsing:** The direct entry decodes raw JSON but may not run a detector until Cases validates the entire corpus. BenchmarkRunner validates both candidate outputs and aborts on invalid JSON, exceptions, or observable mutation.
- **A-03 Side effects:** Within the component graph, BenchmarkRunner alone may read local case files, write benchmark output/diagnostics, or determine the exit code. Redactor, Cases, and Scorer may not import built-ins; BenchmarkRunner may import only the built-in file-read, path, and module-URL modules. No writes to files, network access, subprocesses, or ambient configuration in product/benchmark components.
- **A-04 Required benchmark gate:** Every PR must satisfy the [full benchmark criteria](#required-pr-gate). The checks harness enforces this policy; no component imports checks.
