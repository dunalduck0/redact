import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactJSON, type JsonValue } from '../redact.ts';
import { assertJson, parseCases, type Case, type Json } from './cases.ts';
import { scoreCases, type Observation, type Report } from './score.ts';

export type Detector = (input: Parameters<typeof redactJSON>[0]) => ReturnType<typeof redactJSON>;

function isArray(value: Json): value is readonly Json[] {
  return Array.isArray(value);
}

function copy(value: Json): JsonValue {
  if (isArray(value)) return value.map(copy);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
  }
  return value;
}

/** Capture the argument's observable state without invoking any properties after the call. */
function watch(value: JsonValue): () => boolean {
  if (value === null || typeof value !== 'object') return () => true;
  const prototype = Object.getPrototypeOf(value);
  const extensible = Object.isExtensible(value);
  const keys = Reflect.ownKeys(value);
  const properties = keys.map((key) => Object.getOwnPropertyDescriptor(value, key));
  const children = Object.values(value).map(watch);
  return () => {
    const current = Reflect.ownKeys(value);
    return Object.getPrototypeOf(value) === prototype && Object.isExtensible(value) === extensible
      && current.length === keys.length && keys.every((key, index) => {
        const before = properties[index];
        const after = Object.getOwnPropertyDescriptor(value, key);
        return key === current[index] && before !== undefined && after !== undefined && 'value' in after
          && Object.is(before.value, after.value) && before.writable === after.writable
          && before.enumerable === after.enumerable && before.configurable === after.configurable;
      }) && children.every((unchanged) => unchanged());
  };
}

function invoke(detector: Detector, value: Json, id: string, invocation: 1 | 2): JsonValue {
  const context = `A-02 case '${id}', invocation ${invocation}`;
  const argument = copy(value);
  const unchanged = watch(argument);
  let output: JsonValue;
  try {
    output = detector(argument);
  } catch (error) {
    throw new Error(`${context}: detector threw`, { cause: error });
  }
  if (!unchanged()) throw new Error(`${context}: detector mutated its argument`);
  try {
    assertJson(output);
    return copy(output);
  } catch (error) {
    throw new Error(`${context}: invalid result (${error instanceof Error ? error.message : 'not JSON'})`, { cause: error });
  }
}

export function runBenchmark(cases: readonly Case[], detector: Detector): Report {
  const observations: Observation[] = cases.map((entry) => {
    const first = invoke(detector, entry.input, entry.id, 1);
    const second = invoke(detector, first, entry.id, 2);
    return { case: entry, first, second };
  });
  return scoreCases(observations);
}

function readCase(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`A-02 ${file}: cannot read case file`, { cause: error });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`A-02 ${file}: invalid JSON in case file`, { cause: error });
  }
}

function main(): void {
  const directory = fileURLToPath(new URL('./cases/', import.meta.url));
  const raw = readdirSync(directory).filter((name) => name.endsWith('.json')).sort()
    .map((name) => readCase(join(directory, name)));
  let cases: readonly Case[];
  try {
    cases = parseCases(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'invalid corpus';
    throw new Error(`A-02 benchmark/cases: ${reason}`, { cause: error });
  }
  const report = runBenchmark(cases, redactJSON);
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Benchmark execution failed');
    process.exitCode = 1;
  }
}
