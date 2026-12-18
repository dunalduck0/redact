# Working on redact

Use `redactText` for plain text or `redactJSON` for decoded JSON values before displaying, logging, or sharing them. The synchronous Redactor never loads fixtures or depends on the benchmark at runtime.

- [Architecture map](ARCHITECTURE.md): scope and component boundaries.
- [Design and contracts](docs/design-docs/design.md): Redactor usage and limits, component boundaries, and benchmark semantics.
- [Active execution plan](docs/exec-plans/active/plan.md): approval, milestones, and enforcement evidence.
- [Verification gate](docs/verification.md): gate entry points, fixtures, and expected results.

Obtain explicit approval before implementation. Build the architecture linter, structural tests, and PR gate first. Run `node checks/architecture.ts` and `node checks/gate.ts` from the repository root on every subsequent milestone commit and PR (Node.js 22.18+ on 22.x or 24+, not 23.x; native ESM TypeScript, no build).

The full benchmark is mandatory for every PR (A-04). The gate runs `node benchmark/run.ts` with the default Redactor. A single regression, skipped case, or incomplete run blocks merging. Incremental checks cannot substitute for this run. Record execution evidence only in the active plan.

Keep the project standalone and local. Use only invented, nonfunctional `DEMO_*` sample values.
