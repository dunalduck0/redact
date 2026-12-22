# redact architecture

`redact` is a standalone synchronous TypeScript library. A consumer passes a string to `redactText` or a decoded JSON value to `redactJSON` and receives the result directly before displaying, logging, or sharing it. Redactor has no runtime dependencies, does no I/O, and neither mutates input nor shares result containers with it. It never imports benchmark modules or loads fixtures and needs no corpus.

The benchmark uses versioned, independently labeled JSON cases. BenchmarkRunner depends on Redactor, Cases, and Scorer. Within the component graph, only BenchmarkRunner reads case data; Cases validates decoded data without I/O, and the pure Scorer depends on Cases for types only. Another detector can use BenchmarkRunner in tests without changing cases or scoring, but never replaces the required run.

The benchmark is mandatory for every PR, including documentation-only changes. Outside the component graph, `node checks/gate.ts` runs `node benchmark/run.ts` with the default Redactor against the entire corpus. Any regression or incomplete run blocks merging (A-04).

Source and the benchmark use native, erasable ESM TypeScript on Node.js 22.18+ (22.x line) or 24+ without a build step. Only the distribution harness under `checks/` uses a pinned development compiler. It stages the Redactor alone as ESM JavaScript and declarations outside the source tree, then verifies the actual npm tarball. No compiler or TypeScript loader is required by installed consumers.

See the [design](docs/design-docs/design.md) for boundaries and data flow, the [verification specification](docs/verification.md) for checks, and the [active plan](docs/exec-plans/active/plan.md) for execution and enforcement evidence.
