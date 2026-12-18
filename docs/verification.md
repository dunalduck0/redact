# redact verification

See the [design](design-docs/design.md) for rule and contract definitions. See the [active execution plan](exec-plans/active/plan.md) for execution and enforcement evidence.

## Runtime

Checks and the benchmark run directly as native, erasable TypeScript on Node.js 22.18+ (22.x line) or Node.js 24+; avoid Node.js 23.x. Source is ESM with explicit `.ts` extensions on relative imports. There is no build step, and Node does not type-check: it only strips erasable type syntax, so type-only constructs must remain erasable.

## Commands

Run every command from the repository root. Each exits zero on success and nonzero on failure. Record execution evidence only in the active plan's progress log.

```sh
node checks/architecture.ts
node checks/gate.ts
node --test checks/architecture.test.ts
node --test checks/boundaries.test.ts
node --test checks/redactor.test.ts
node --test checks/cases.test.ts
node --test checks/score.test.ts
node --test checks/run.test.ts
node benchmark/run.ts
```

`node checks/architecture.ts` checks the live architecture; `node checks/gate.ts` runs that check and every registered suite below. Run `node checks/architecture.ts` and `node checks/gate.ts` on every subsequent milestone commit and PR; the automated commit/PR gate invokes the same `node checks/gate.ts` command.

## Cases

Test the standalone Redactor directly, without benchmark modules or a corpus. A negative fixture succeeds as a test only if the underlying check rejects it or Scorer reports the specified discrepancy. Architecture and structural diagnostics must include rule or contract ID, offending path and location, and remediation. Contract fixtures must accept the prescribed exports and reject missing or incompatible ones with their contract ID.

| Rule / contract | Positive case | Negative case | Command | Expected result |
|---|---|---|---|---|
| A-01 | Four owned component files with exactly the allowed dependency forms; comments and literals resembling imports are ignored. | Redactor imports Cases, Scorer value-imports Cases, or a component introduces an unexpected path, re-export, dynamic import, or third-party dependency. | `node checks/architecture.ts`; `node --test checks/architecture.test.ts` | Valid tree exits zero; each invalid fixture exits nonzero with `A-01`, location, and the allowed path or import form. |
| A-02 | Valid corpus reaches the detector; both valid outputs reach scoring. | Malformed or inconsistently labeled corpus never reaches the detector; a non-JSON result on either invocation, detector throw, or observable mutation never reaches scoring. | `node --test checks/boundaries.test.ts`; `node --test checks/run.test.ts` | Valid case yields one report; invalid corpus or invocation gives an `A-02` diagnostic with file or case and location or invocation, rejection reason, and no partial report. |
| A-03 | Pure components have no built-in imports or ambient effects; only BenchmarkRunner reads local case files and reports from its direct entry. | Pure component attempts filesystem or console access; BenchmarkRunner attempts a filesystem write, network access, or subprocess launch. | `node checks/architecture.ts`; `node --test checks/architecture.test.ts` | Valid tree exits zero; invalid fixtures exit nonzero with `A-03`, location, and the allowed entry point or operation. |
| C-01 | Replace the whole values of `authorizationHeader`, `privateKeyPem`, and `accessTokenValue`, and mask each occurrence in mixed text while retaining the embedded `Bearer` scheme. Preserve `tokenCount`, neighbors, array order, and input containers. A second redaction produces an equal result. | Preserve clean text and harmless name near-misses; reject test variants that omit a mask, mask only part of a selected field, remove the embedded scheme, mutate the input, or share nested containers. | `node --test checks/redactor.test.ts` | Assertions require exact strings and deep JSON equality, unchanged input, distinct output containers, and idempotency. Negative variants fail the corresponding assertion. |
| C-02 | Cases validates already decoded versioned case objects with stable IDs, adjacent structured fields, two independent spans in one string, and a clean control, without I/O. | Reject empty corpus, duplicate case or target IDs, unsupported version, overlapping or out-of-range spans, and unlabelled expected edits, including changes in clean controls. | `node --test checks/cases.test.ts` | Valid corpus returns all case/target IDs; invalid corpus throws with case or file context, path or index, and the validation reason. |
| C-03 | Fixture has two positive cases (two spans in one, one field in the other) and one clean control. Correct results on both invocations yield coverage `3/3`, false positives `0/3` (clean `0/1`, positive `0/2`), exact output `3/3`, and idempotency `3/3`. Also exercise a clean-only corpus. | Vary independently: truncated marker or marker with an invented remainder at one span; untouched second span while the first is masked; masked harmless content in a clean control; changed `tokenCount` in a positive; deleted protected separator between spans; second result differs from the first; empty or duplicate observations. | `node --test checks/score.test.ts` | Partial and missed spans each yield coverage `2/3` and exact output `2/3`, with only the affected ID uncovered. Clean over-redaction or positive collateral each yields false positives `1/3` overall (`1/1` for the affected clean stratum or `1/2` for the affected positive stratum); a deleted separator is positive collateral. A second-output-only change yields idempotency `2/3` without changing the other counts. A zero denominator is `n/a`; empty or duplicate observations throw. |
| C-04 | Use one corpus with the default detector and an alternate synchronous detector; import BenchmarkRunner without triggering I/O. A deterministic identity detector produces the same denominators as the default. | Broken JSON, detector throw, non-JSON output on either pass, or mutation between call and return. | `node --test checks/run.test.ts`; `node benchmark/run.ts` | Direct valid run exits zero and emits one report; injected detector uses the same scoring path. A broken corpus or detector yields a contextual error, no partial report, and a nonzero exit at the direct entry boundary. |

For C-01 through C-04, `node --test checks/architecture.test.ts` also covers the structural export and signature fixtures. The functional checks above cover behavior not provable by structure. Verification uses only local, invented, nonfunctional `DEMO_*` specimens; results are evidence for the specified cases, not benchmark claims.
