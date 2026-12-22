import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const compiler = join(root, 'checks', 'node_modules', 'typescript', 'bin', 'tsc');
const npm = process.env.npm_execpath;
assert.ok(npm, 'Use npm run pack:release');
const { name, version, type, license, engines } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'redact-pack-'));
const stage = join(work, 'package');
const consumer = join(work, 'consumer');
const flags = ['--strict', '--target', 'ES2022', '--module', 'NodeNext', '--newLine', 'lf'];
const offline = ['--offline', '--ignore-scripts', '--no-audit', '--no-fund'];

function run(cwd: string, ...args: string[]): string {
  return execFileSync(process.execPath, args, { cwd, encoding: 'utf8' });
}

try {
  mkdirSync(stage);
  mkdirSync(consumer);
  run(root, compiler, ...flags, '--declaration', '--outDir', stage, 'redact.ts');
  for (const file of ['LICENSE', 'README.md']) {
    writeFileSync(join(stage, file), readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n'));
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify({
    name, version, type, license, engines, private: true,
    exports: { '.': { types: './redact.d.ts', import: './redact.js' } },
    types: './redact.d.ts',
  }, null, 2) + '\n');

  const [archive] = JSON.parse(run(stage, npm, 'pack', '--json', '--ignore-scripts', '--pack-destination', consumer));
  assert.deepEqual(archive.files.map((file: { path: string }) => file.path).sort(),
    ['LICENSE', 'README.md', 'package.json', 'redact.d.ts', 'redact.js']);
  const path = join(consumer, archive.filename);
  const integrity = `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}`;
  assert.equal(archive.integrity, integrity);

  writeFileSync(join(consumer, 'package.json'), JSON.stringify({
    private: true, type: 'module', dependencies: { [name]: `file:${archive.filename}` },
  }));
  run(consumer, npm, 'install', '--package-lock-only', ...offline);
  const lock = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages[`node_modules/${name}`].integrity, integrity);
  run(consumer, npm, 'ci', '--omit=dev', ...offline);
  copyFileSync(join(root, 'checks', 'fixtures', 'consumer.ts'), join(consumer, 'consumer.ts'));
  run(consumer, compiler, ...flags, 'consumer.ts');
  run(consumer, '--no-experimental-strip-types', 'consumer.js');

  copyFileSync(path, join(root, archive.filename));
  console.log(`${archive.filename} ${integrity}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
