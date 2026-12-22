# redact v0.2.1

A synchronous, [MIT-licensed](LICENSE) library for masking recognizable credentials in text or decoded JSON. No runtime dependencies, I/O, or benchmark files are required. Use Node.js 22.18+ on 22.x or 24+ (not 23.x).

## Install the release asset

Once the v0.2.1 asset is published, use its **versioned tarball URL**, not the registry package named `redact`, a moving branch, or GitHub's source archive. The tarball contains compiled ESM JavaScript and TypeScript declarations, with no install scripts. The package is private to prevent registry publication.

```sh
npm install --ignore-scripts --save-exact https://github.com/dunalduck0/redact/releases/download/v0.2.1/redact-0.2.1.tgz
node -p "require('./package-lock.json').packages['node_modules/redact'].integrity"
```

Compare the full `sha512-...` value with the independently trusted release build's integrity before using the package. Commit both `package.json` and `package-lock.json` with the exact URL and verified integrity. Use `npm ci` in CI; never regenerate the lock during deployment. For a production-only Docker install:

```dockerfile
FROM node:24
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
```

## Use

```ts
import { redactText, redactJSON } from 'redact';

redactText('Bearer DEMO_HEADER; tokenCount=2');
// 'Bearer [REDACTED]; tokenCount=2'

redactJSON({ password: 'DEMO_PASSWORD', log: 'token=DEMO_VALUE' });
// { password: '[REDACTED]', log: 'token=[REDACTED]' }

redactText('DEMO_A DEMO_A; PGPASSWORD=DEMO_B; tokenCount=2', {
  exactSecrets: ['DEMO_A'],
  maxInputLength: 16_384,
});
// '[REDACTED] [REDACTED]; PGPASSWORD=[REDACTED]; tokenCount=2'
```

Both APIs accept `exactSecrets`: case-sensitive literal strings of at least four UTF-16 code units. Shorter or empty entries throw `TypeError` to avoid mass masking. All original occurrences are masked, including overlaps. In JSON this includes keys and string values; colliding output keys throw `TypeError` instead of silently losing data.

`maxInputLength` counts UTF-16 code units in text or across all decoded JSON strings and keys, **not** serialized bytes or punctuation. JSON also accepts `maxDepth` (root zero, each child one deeper). Limits are inclusive non-negative safe integers, unset by default. Exceeding either throws the exported `RedactionLimitError` before matching, with no input in the message or partial output. The caller decides whether to withhold a result or log anything; do not log raw input on failure.

`redactJSON` returns a new JSON tree. It masks sensitive fields whole and treats strings as text, including serialized JSON. It does not parse strings or support cycles or non-JSON objects.

Version 0.2.1 also masks seven-character Bearer tokens with an internal dot, names ending in `-token`, `-password` or `-secret`, parentheses inside unquoted passwords, and decoded `__Host-<lowercase>_session` and `__Host-<lowercase>_signin` fields.

Detection is heuristic, not a guarantee of safe disclosure. Other short standalone Bearer credentials and some numeric codes are left visible, while public PEM blocks and some unrelated codes or cookies are masked. Quote passwords containing whitespace or field separators. Literals do not automatically match encoded or escaped variants.

## From a checkout

Import `./redact.ts` directly from local ESM source without a build. To build and verify `redact-0.2.1.tgz` locally, run `npm ci --prefix checks --ignore-scripts` then `npm run pack:release`. This prints the archive's SHA-512 integrity and does not publish it. Plain `npm pack` at the root packages the source tree instead.

See the [matching rules and limitations](docs/design-docs/design.md#plain-text) and [verification guide](docs/verification.md). Run `node checks/gate.ts` from the checkout root for the full benchmark and test suites.
