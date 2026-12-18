# Working on redact

Use the standalone, synchronous Redactor before displaying, logging, or sharing text or JSON. It returns a result directly, with no I/O or benchmark dependency. The optional local benchmark uses Cases, Scorer, and BenchmarkRunner.

- [Architecture map](ARCHITECTURE.md): scope and component boundaries.
- [Design and contracts](docs/design-docs/design.md): Redactor usage and limits, component boundaries, and benchmark semantics.
- [Active execution plan](docs/exec-plans/active/plan.md): approval, milestones, and enforcement evidence.
- [Verification gate](docs/verification.md): gate entry points, fixtures, and expected results.

Obtain explicit approval before implementation. Build the enforcement harness (architecture linter, structural tests, and automated commit/PR gate) before feature work. Run `node checks/architecture.ts` and `node checks/gate.ts` from the repository root on every subsequent milestone commit and PR (Node.js 22.18+ on 22.x or 24+, not 23.x; native ESM TypeScript, no build). Record execution evidence only in the active plan; an architecture rule is enforced only by executable checks in the gate.

Keep the project standalone and local. Use only invented, nonfunctional `DEMO_*` sample values.
