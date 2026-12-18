# redact execution plan

Status: draft

**Approval:** Explicit approval is required before implementation. The architecture is designed, not enforced. The existing `package.json` and `redact.ts` are unverified drafts, not acceptance evidence, and are preserved byte-for-byte in this planning pass. No application, harness, corpus, or gate work is authorized in this pass.

References: [design](../../design-docs/design.md) and [verification gate](../../verification.md).

**Goal:** Deliver a standalone synchronous Redactor for text and decoded JSON, with no I/O or corpus dependency. The full benchmark is mandatory for every PR (A-04). This planning-only PR specifies the gate; it does not implement it.

**Bootstrap:** Build the three milestones in order on the same implementation branch. No intermediate milestone may bypass the gate or merge separately while the full benchmark is unavailable.

**Runtime:** Native, erasable TypeScript on Node.js 22.18+ (22.x line) or Node.js 24+; avoid Node.js 23.x. ESM with explicit `.ts` extensions, no build step, and no automatic type-checking. All commands below run from the repository root and describe executable checks still to be implemented, not completed runs.

## Milestones

### M-01 — Establish executable enforcement

- **Depends on:** Explicit plan approval.
- **Owns:** `checks/`, minimal project scaffold in `package.json` only as needed, and the required PR gate definition (every PR, no path filters or opt-outs).
- **Work:** Establish direct execution of native TypeScript and implement the `checks/architecture.ts` and `checks/gate.ts` entry points. Lint every present component and scan the owned source scope for unexpected executable files. Use independently supplied valid and invalid fixture trees to test the complete four-component graph before all live files exist. The structure checker must resolve project imports, distinguish type imports, and reject unsupported loading syntax; it must not match comments or string contents as imports. Check required exports and signatures of all four contracts using fixtures with correct, missing, and incompatible exports; activate these checks on live contracts as the owning milestones deliver them. Compare presence, export kind, and declared parameters/returns mechanically; behavioral contract tests are separate.
- **Work (rule families):** Enforce A-01 with layout and dependency fixtures (allowed graph vs. forbidden edges, unexpected paths, and load syntax); enforce the structural part of A-03 with approved BenchmarkRunner imports/entry operations vs. forbidden built-ins and side-effect entry points. Add a reusable A-02 boundary test driven by valid and invalid corpus/candidate fixtures against a harness double; require the same test against BenchmarkRunner in M-03. Gate structural contract fixtures and any registered live suites, propagate nonzero exits, and have the required PR gate invoke the identical `checks/gate.ts` entry point. Treat fixture-only coverage as evidence about the harness, not verification of missing product paths.
- **Work (A-04 gate):** Have `node checks/gate.ts` launch `node benchmark/run.ts` with the default Redactor, compare case and target IDs at base and head, and apply the [required PR criteria](../../design-docs/design.md#required-pr-gate). In `checks/boundaries.test.ts`, exercise a correct report and all negative A-04 fixtures, including one missed target, a removed or duplicated case or target, and missing results. The live stage must fail until M-02 supplies the corpus and M-03 supplies the runner.
- **Done when:** `node checks/architecture.ts`, `node --test checks/architecture.test.ts`, and `node --test checks/boundaries.test.ts` succeed; valid fixtures are accepted and invalid fixtures are rejected with rule or contract ID, location, and remediation. `node checks/gate.ts` runs every registered stage, and its live benchmark stage exits nonzero with an `A-04` diagnostic naming the missing runner or corpus. A failing check makes `node checks/gate.ts` fail, and an automated PR gate run of `node checks/gate.ts` records the same result. Record that these are incremental results, not a passed required PR gate, and the distinction between fixture evidence and live checks, in the progress log.

### M-02 — Redactor and independently authored cases

- **Depends on:** M-01.
- **Owns:** `redact.ts`, `benchmark/cases.ts`, `benchmark/cases/`, `checks/redactor.test.ts`, and `checks/cases.test.ts`.
- **Work:** Review the drafts as unverified. Implement and verify C-01 and C-02, including standalone `redactText` and `redactJSON` calls (root string and JSON tree), preservation of an embedded authorization scheme, the named whole-field regressions, multiple labeled targets in one string, serialized target validation (span endpoints and field-without-offsets), and clean controls. Author synthetic expected outputs and annotations without running a detector to generate either. Register both live suites in the gate. Continue checking A-01 and A-03 against the live modules.
- **Done when:** `node --test checks/redactor.test.ts` and `node --test checks/cases.test.ts` succeed, including mutation and invalid-label rejection; every milestone commit runs `node checks/architecture.ts` (green) and `node checks/gate.ts`, whose stages other than the benchmark pass while the benchmark stage still fails closed for the missing runner. These incremental results do not mean the required PR gate has passed.

### M-03 — Score, run, and integrate the required benchmark gate

- **Depends on:** M-02.
- **Owns:** `benchmark/score.ts`, `benchmark/run.ts`, `checks/score.test.ts`, and `checks/run.test.ts`.
- **Work:** Implement C-03 and C-04 and activate A-02 against BenchmarkRunner and its direct entry. Register both suites in the gate and require all component files and live contract suites. Exercise BenchmarkRunner with the default Redactor and synthetic alternate detectors, including the reused-nested-output snapshot regression, and feed that detector's report through the A-04 gate evaluation to confirm it fails; assert denominator arithmetic and every negative Scorer case in verification. Integrate the live A-04 benchmark stage so `node checks/gate.ts` runs the full checked-in corpus with the default Redactor on every PR, without path filters or opt-outs. Publish no performance claims.
- **Done when:** All verification cases succeed, including `node --test checks/score.test.ts` and `node --test checks/run.test.ts`; `node benchmark/run.ts` emits one report with counts and no execution errors; a malformed corpus or invalid detector fails without a report. `node checks/architecture.ts` and `node checks/gate.ts` are green, including the full benchmark stage with every target covered, zero false positives, and exact, idempotent output on every case; an automated PR gate run of `node checks/gate.ts` records the same result.

## Progress log

- Planning artifacts created; explicit approval pending. No implementation or executable verification is recorded.
- PLAN UPDATED IN PLACE: Added the `## Milestones` heading with nested `### M-01`–`### M-03`; replaced bare entry-point paths with literal Node commands (`node checks/architecture.ts`, `node checks/gate.ts`, `node --test checks/<name>.test.ts`, `node benchmark/run.ts`) in each Done when and in verification; documented the supported native TypeScript runtime (Node.js 22.18+ on 22.x or 24+, not 23.x; ESM; explicit `.ts`; no build; no type-checking). Architecture, IDs, contracts, scoring, and approval boundary unchanged. Status remains draft; no implementation or executable verification is recorded.
- PLAN UPDATED IN PLACE: Put standalone Redactor usage first, clarified the separation between the library and the benchmark and its I/O boundary, and synchronized BenchmarkRunner naming, examples, and verification expectations. Scope, milestone order, and approval requirements are unchanged.
- PLAN UPDATED IN PLACE: Renamed the proposed JSON API to `redactJSON`, defined span endpoints, and specified immediate deep snapshots with a reused-output regression case.
- PLAN UPDATED IN PLACE: Specified the required benchmark gate (A-04) and its fixtures. M-01 builds the gate; M-03 integrates the live benchmark. The plan remains a draft pending approval.
