// Fixture BenchmarkRunner double: structurally valid, not the product.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactJSON, type JsonValue } from '../redact.ts';
import { parseCases, type Case } from './cases.ts';
import { scoreCases, type Observation, type Report } from './score.ts';

export type Detector = (input: Parameters<typeof redactJSON>[0]) => ReturnType<typeof redactJSON>;

function copy(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export function runBenchmark(cases: readonly Case[], detector: Detector): Report {
  const observations: Observation[] = cases.map((entry) => {
    const first = copy(detector(copy(entry.input)));
    const second = copy(detector(copy(first)));
    return { case: entry, first, second };
  });
  return scoreCases(observations);
}

function main(): void {
  const directory = fileURLToPath(new URL('./cases/', import.meta.url));
  const raw = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(directory, name), 'utf8')) as unknown);
  const report = runBenchmark(parseCases(raw), redactJSON);
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`benchmark error: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
