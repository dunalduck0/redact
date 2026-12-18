# redact architecture

`redact` is a standalone synchronous TypeScript library. A consumer passes a string to `redactText` or a JSON tree to `redact` and receives the result directly before displaying, logging, or sharing it. Redactor has no runtime dependencies, does no I/O, and neither mutates input nor shares result containers with it. It never imports benchmark modules or loads fixtures and needs no corpus.

The optional local benchmark uses versioned, independently labeled JSON cases. BenchmarkRunner depends on Redactor, Cases, and Scorer. Only BenchmarkRunner reads case files; Cases validates decoded data without I/O, and the pure Scorer depends on Cases for types only. Another detector can use BenchmarkRunner without changing cases or scoring.

The project uses native, erasable ESM TypeScript on Node.js 22.18+ (22.x line) or 24+ without a build step.

See the [design](docs/design-docs/design.md) for boundaries and data flow, the [verification specification](docs/verification.md) for checks, and the [active plan](docs/exec-plans/active/plan.md) for execution and enforcement evidence.
