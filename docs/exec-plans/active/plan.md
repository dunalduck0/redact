# redact execution plan

Status: draft

**Approval:** Explicit approval is required before implementation. The architecture is designed, not enforced. The existing `package.json` and `redact.ts` are unverified drafts, not acceptance evidence, and are preserved byte-for-byte in this planning pass. No application, harness, corpus, or gate work is authorized in this pass.

References: [design](../../design-docs/design.md) and [verification gate](../../verification.md).

**Goal:** Deliver the standalone synchronous Redactor for use before displaying, logging, or sharing text or JSON, with no I/O or corpus dependency. The local benchmark is optional.

**Runtime:** Native, erasable TypeScript on Node.js 22.18+ (22.x line) or Node.js 24+; avoid Node.js 23.x. ESM with explicit `.ts` extensions, no build step, and no automatic type-checking. All commands below run from the repository root and describe executable checks still to be implemented, not completed runs.

## Milestones

### M-01 — Establish executable enforcement

- **Depends on:** Explicit plan approval.
- **Owns:** `checks/`, minimal project scaffold in `package.json` only as needed, and the automated commit/PR gate definition.
- **Work:** Establish direct execution of native TypeScript and implement the `checks/architecture.ts` and `checks/gate.ts` entry points. Lint every present component and scan the owned source scope for unexpected executable files. Use independently supplied valid and invalid fixture trees to test the complete four-component graph before all live files exist. The structure checker must resolve project imports, distinguish type imports, and reject unsupported loading syntax; it must not match comments or string contents as imports. Check required exports and signatures of all four contracts using fixtures with correct, missing, and incompatible exports; activate these checks on live contracts as the owning milestones deliver them. Compare presence, export kind, and declared parameters/returns mechanically; behavioral contract tests are separate.
- **Work (rule families):** Enforce A-01 with layout and dependency fixtures (allowed graph vs. forbidden edges, unexpected paths, and load syntax); enforce the structural part of A-03 with approved BenchmarkRunner imports/entry operations vs. forbidden built-ins and side-effect entry points. Add a reusable A-02 boundary test driven by valid and invalid corpus/candidate fixtures against a harness double; require the same test against BenchmarkRunner in M-03. Gate structural contract fixtures and any registered live suites, propagate nonzero exits, and have the automated commit/PR gate invoke the identical `checks/gate.ts` entry point. Treat fixture-only coverage as evidence about the harness, not verification of missing product paths.
- **Done when:** `node checks/architecture.ts`, `node checks/gate.ts`, `node --test checks/architecture.test.ts`, and `node --test checks/boundaries.test.ts` succeed; valid fixtures are accepted and invalid fixtures are rejected with rule or contract ID, location, and remediation. A failing check makes `node checks/gate.ts` fail, and an automated commit/PR gate run of `node checks/gate.ts` records the same result. Record the distinction between fixture evidence and live checks in the progress log.

### M-02 — Redactor and independently authored cases

- **Depends on:** M-01.
- **Owns:** `redact.ts`, `benchmark/cases.ts`, `benchmark/cases/`, `checks/redactor.test.ts`, and `checks/cases.test.ts`.
- **Work:** Review the drafts as unverified. Implement and verify C-01 and C-02, including standalone root string and JSON tree calls, preservation of an embedded authorization scheme, the named whole-field regressions, multiple labeled targets in one string, and clean controls. Author synthetic expected outputs and annotations without running a detector to generate either. Register both live suites in the gate. Continue checking A-01 and A-03 against the live modules.
- **Done when:** `node --test checks/redactor.test.ts` and `node --test checks/cases.test.ts` succeed, including mutation and invalid-label rejection; every milestone commit and PR runs both `node checks/architecture.ts` and `node checks/gate.ts`, and both are green before completion.

### M-03 — Score and run the first local benchmark

- **Depends on:** M-02.
- **Owns:** `benchmark/score.ts`, `benchmark/run.ts`, `checks/score.test.ts`, and `checks/run.test.ts`.
- **Work:** Implement C-03 and C-04 and activate A-02 against BenchmarkRunner and its direct entry. Register both suites in the gate and require all component files and live contract suites. Exercise BenchmarkRunner with the default Redactor and synthetic alternate detectors; assert denominator arithmetic and every negative Scorer case in verification. Wire local reporting without publishing performance claims.
- **Done when:** All verification cases succeed, including `node --test checks/score.test.ts` and `node --test checks/run.test.ts`; `node benchmark/run.ts` emits one report with counts and no execution errors; a malformed corpus or invalid detector fails without a report. Every milestone commit and PR runs both `node checks/architecture.ts` and `node checks/gate.ts`, and both are green before completion.

## Progress log

- Planning artifacts created; explicit approval pending. No implementation or executable verification is recorded.
- PLAN UPDATED IN PLACE: Added the `## Milestones` heading with nested `### M-01`–`### M-03`; replaced bare entry-point paths with literal Node commands (`node checks/architecture.ts`, `node checks/gate.ts`, `node --test checks/<name>.test.ts`, `node benchmark/run.ts`) in each Done when and in verification; documented the supported native TypeScript runtime (Node.js 22.18+ on 22.x or 24+, not 23.x; ESM; explicit `.ts`; no build; no type-checking). Architecture, IDs, contracts, scoring, and approval boundary unchanged. Status remains draft; no implementation or executable verification is recorded.
- PLAN UPDATED IN PLACE: Put standalone Redactor usage first, clarified the optional benchmark and its I/O boundary, and synchronized BenchmarkRunner naming, examples, and verification expectations. Scope, milestone order, and approval requirements are unchanged.
