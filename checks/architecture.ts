import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDiagnostic } from './lib/diagnostic.ts';
import { lintTree } from './lib/lint.ts';
import { loadTree } from './lib/tree.ts';

/**
 * Architecture linter entry point: `node checks/architecture.ts [--root <dir>]`.
 * Lints the repository (or a fixture tree) for A-01, A-03, and live C-01..C-04 structure.
 */
const usage = 'usage: node checks/architecture.ts [--root <dir>]';
const args = process.argv.slice(2);
let root = resolve(fileURLToPath(new URL('..', import.meta.url)));
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--root' && args[index + 1] !== undefined) {
    root = resolve(args[index + 1] as string);
    index += 1;
  } else {
    process.stderr.write(`${usage}\n`);
    process.exit(2);
  }
}

const diagnostics = lintTree(loadTree(root));
if (diagnostics.length > 0) {
  for (const diagnostic of diagnostics) process.stderr.write(`${formatDiagnostic(diagnostic)}\n`);
  process.stderr.write(`architecture: FAIL (${diagnostics.length} diagnostic${diagnostics.length === 1 ? '' : 's'})\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('architecture: PASS\n');
}
