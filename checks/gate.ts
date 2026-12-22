import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGate } from './lib/gate.ts';

/**
 * Required PR gate: `node checks/gate.ts [--base <revision>] [--root <dir>]`.
 *
 * Runs the runtime check, PR gate definition check, architecture linter, every
 * registered suite, and the full benchmark (A-04). The base defaults to HEAD
 * locally; under GitHub Actions (automated PR mode) `--base` is required.
 */
const usage = 'usage: node checks/gate.ts [--base <revision>] [--root <dir>]';
const args = process.argv.slice(2);
let root = resolve(fileURLToPath(new URL('..', import.meta.url)));
let base: string | null = null;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  const value = args[index + 1];
  if ((arg === '--base' || arg === '--root') && value !== undefined) {
    if (arg === '--base') base = value;
    else root = resolve(value);
    index += 1;
  } else {
    process.stderr.write(`${usage}\n`);
    process.exit(2);
  }
}

const automated = process.env.GITHUB_ACTIONS === 'true';
if (base === null && !automated) base = 'HEAD';
process.exitCode = runGate({
  root,
  base,
  baseRequired: automated,
  write: (line) => process.stdout.write(`${line}\n`),
});
