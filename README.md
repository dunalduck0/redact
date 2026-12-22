# redact v0.1.0

A synchronous TypeScript source library for masking recognizable credentials before displaying, logging, or sharing text or decoded JSON. No runtime dependencies, I/O, or benchmark files are required. The npm package is private.

Import the source from a local ESM checkout with Node.js 22.18+ on 22.x or 24+ (not 23.x). No build or install is needed.

```ts
import { redactText, redactJSON } from './redact.ts';

redactText('Bearer DEMO_HEADER; tokenCount=2');
// 'Bearer [REDACTED]; tokenCount=2'

redactJSON({ password: 'DEMO_PASSWORD', log: 'token=DEMO_VALUE' });
// { password: '[REDACTED]', log: 'token=[REDACTED]' }
```

`redactJSON` returns a new JSON tree. It masks sensitive fields whole and treats strings as text, including serialized JSON. It does not parse strings or support cycles or non-JSON objects.

Detection is heuristic, not a guarantee of safe disclosure. For example, short standalone Bearer credentials and some numeric codes are left visible, while public PEM blocks and some unrelated codes or cookies are masked. Callers remain responsible for exact-secret handling, input limits, and logging decisions.

See the [matching rules and limitations](docs/design-docs/design.md#plain-text) and [verification guide](docs/verification.md). Run `node checks/gate.ts` from the checkout root for the full benchmark and test suites.
