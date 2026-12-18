# redact design

See the [active execution plan](../exec-plans/active/plan.md) for current execution and enforcement. See [verification](../verification.md) for executable expectations.

## Initial scope

Support synchronous redaction of strings and JSON trees with no runtime dependencies, configuration, network, or I/O in the library. Recognize standalone authorization values, private-key blocks, and known sensitive field names including `authorizationHeader`, `privateKeyPem`, and `accessTokenValue`; test embedded sensitive assignments with multiple targets per string. Match sensitive names, not arbitrary substrings: preserve `tokenCount`, keys, and unrelated values. Replace only the declared value or text span with `[REDACTED]`. Retain surrounding text, including an authorization scheme when the match is an embedded credential. A matched structured field replaces the selected value as a unit and is not traversed further. The small benchmark specifies regression behavior, not exhaustive credential detection.

Source is native, erasable TypeScript run directly by Node.js 22.18+ (22.x line) or Node.js 24+ (not 23.x) as ESM, with explicit `.ts` imports, no build step, and no automatic type-checking. Assume finite JSON trees: strings, finite numbers, booleans, null, dense arrays, and plain objects with enumerable string data keys. Exclude cycles, accessors, sparse arrays, custom instances, and other non-JSON values. Treat object key order as irrelevant, but array order and string content as exact. Benchmark data is hand-authored and purely synthetic: no real or partially masked credentials, raw logs, or copied or private material. No consumer projects or integrations are in scope.

## Target layout

```text
redact.ts                      Public redaction logic; no I/O
benchmark/
  cases.ts                     Case schema and boundary validation
  cases/                       Independent JSON case files
  score.ts                     Pure scoring and aggregation
  run.ts                       Local benchmark entry and detector adapter
checks/
  architecture.ts              Architecture linter entry point
  gate.ts                      Repository gate entry point
  *.test.ts                    Structural and behavioral suites with fixtures
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Redactor | `redact.ts` | Runner | Exports `JsonValue`, `redactText(text: string): string`, and `redact(value: JsonValue): JsonValue`. Synchronous, deterministic, and idempotent on valid input. Returns redacted values without mutating input or sharing mutable containers with it. Invalid non-JSON input is outside the typed library contract. |
| C-02 | Cases | `benchmark/cases.ts` | Scorer, Runner | `parseCases(raw: unknown): readonly Case[]` validates the complete decoded corpus and exports `Case` and `Target` types. `assertJson(value: unknown): void` rejects non-JSON values at the benchmark boundary. Validation errors identify the case or file context (supplied by the caller if decoding fails), offending path or index, and reason. Empty corpus, invalid labels, and inconsistent expectations are errors. |
| C-03 | Scorer | `benchmark/score.ts` | Runner | `scoreCases(observations: readonly Observation[]): Report` consumes validated cases and two JSON outputs per case, and returns case/target results and aggregate numerator/denominator pairs. `Observation` contains the case, first output, and second output. No detector calls, I/O, or mutation. Rejects empty observations and duplicate case IDs rather than producing a misleading report. |
| C-04 | Runner | `benchmark/run.ts` | None | `runBenchmark(cases: readonly Case[], detector: Detector): Report` accepts validated cases and a synchronous candidate shaped as `(input: Parameters<typeof redact>[0]) => ReturnType<typeof redact>`. Passes fresh input copies on both invocations, rejects observable mutation or non-JSON results, and surfaces detector exceptions with case ID and invocation. The direct entry reads local case files, validates the combined corpus, runs the default Redactor, and emits the report. On read, parse, or execution error it emits a diagnostic, exits nonzero, and does not emit a partial report. Importing the module does not run the benchmark. |

```mermaid
flowchart LR
    Redactor
    Cases
    Scorer
    Runner
    Scorer --> Cases
    Runner --> Redactor
    Runner --> Cases
    Runner --> Scorer
```

Arrows point from importer to imported component. The Scorer-to-Cases edge is type-only. Checks may import public interfaces for testing; they are outside the product/benchmark component graph and are never imported by it.

## First use and benchmark data flow

The local caller passes a string to `redactText` or a JSON tree to `redact`, then receives a result with only sensitive text spans or selected field values replaced. The benchmark independently loads its case files, decodes and validates the whole corpus through Cases, then invokes a detector on a copy of each input and again on a copy of its first result. Runner snapshots outputs and passes observations to Scorer; the direct entry prints counts and individual failures. This sequence requires no external consumer. Detector replacement does not change validation, observations, or metric denominators.

Each UTF-8 JSON file contains one case object: `schemaVersion` (initially `1`), stable string `id`, `category` (`authorization`, `private-key`, `access-token`, `mixed`, or `clean`), `input`, `expected`, and `targets`. IDs are unique across the corpus; target IDs are unique within a case. Use stable IDs independent of filename and order. The expected output is independently authored, never generated by a candidate; target labels are authored separately rather than inferred from the expected output. A target has `id`, `kind`, and `path` (an array of string object keys and nonnegative integer array indices; `[]` means root):

- `field` targets select an existing object member's whole value. They cannot select the root or an array element directly.
- `span` targets select a nonempty half-open UTF-16 range in a string at that path. Endpoints must not split a surrogate pair. Each occurrence gets its own ID.

Targets must not overlap or occur inside a selected field. A `clean` case has no targets and has `expected` equal to `input`; every other category has at least one target. A label must select content not already equal to the mask. Validation reconstructs the specified replacements from `input` plus labels and requires exact agreement with the independently authored `expected`. It catches disagreement between labels and expectations, not targets omitted from both. Untargeted data must be retained. Use roots, arrays, and nested objects in the corpus, with a mixed text case containing two individually labeled targets and structured regressions for the three required keys, with harmless neighboring fields. For example, a mixed text case can use `accessTokenValue=DEMO_ONE; accessTokenValue=DEMO_TWO; tokenCount=2` and expect `accessTokenValue=[REDACTED]; accessTokenValue=[REDACTED]; tokenCount=2`. A structured case can use intentionally nonfunctional values such as `DEMO_HEADER`, `DEMO_KEY`, and `DEMO_TOKEN`, with `tokenCount: 2` and `label: "sample"` preserved.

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

## Invariants

- **A-01 Dependency and layout:** Only the four component paths above own executable library/benchmark code. Every project import (including type imports) must resolve to the owning path along a diagram edge, with the stated type-only limit. No cycles, deep imports, re-exports, dynamic loading, or third-party imports. JSON case files are data, not modules.
- **A-02 Boundary parsing:** The direct entry decodes raw JSON but may not run a detector until Cases validates the entire corpus. Runner validates both candidate outputs and aborts on invalid JSON, exceptions, or observable mutation.
- **A-03 Side effects:** Runner alone may read local case files, write benchmark output/diagnostics, or determine the exit code. Non-Runner components may not import built-ins; Runner may import only the built-in file-read, path, and module-URL modules. No writes to files, network access, subprocesses, or ambient configuration in product/benchmark components.
