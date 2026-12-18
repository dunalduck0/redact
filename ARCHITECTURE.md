# redact architecture

`redact` is a standalone synchronous TypeScript library for strings and JSON trees written in native, erasable ESM TypeScript that runs locally on Node.js 22.18+ (22.x line) or 24+ without a build step. The redactor has no runtime dependencies and does not mutate input. The separate local benchmark loads versionable, labeled JSON cases, runs a detector, and scores the observed output against independent expectations. Another detector can use the same runner without changing cases or scoring.

See the [design](docs/design-docs/design.md) for boundaries and data flow, the [verification specification](docs/verification.md) for checks, and the [active plan](docs/exec-plans/active/plan.md) for execution and enforcement evidence.
