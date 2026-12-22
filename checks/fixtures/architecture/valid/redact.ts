// Fixture Redactor double: structurally valid, not the product. import x from 'node:fs'
/* import('node:child_process'); require('node:net'); export * from './benchmark/cases.ts'; console.log(1); */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const MASK = '[REDACTED]';
const ASSIGNMENT = /\b(accessTokenValue)=([^;\s]+)/g;

export const fixtureDecoys = [
  "import { spawn } from 'node:child_process'",
  `export { parseCases } from './benchmark/cases.ts' ${'process.env.DEMO_FLAG'} ${`${'fetch'}`}`,
  /['"`]import\(|require\(/u.source,
];

export function redactText(text: string): string {
  return text.replace(ASSIGNMENT, (_match, name: string) => `${name}=${MASK}`);
}

export function redactJSON(value: JsonValue): JsonValue {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redactJSON);
  if (value !== null && typeof value === 'object') {
    const out: { [key: string]: JsonValue } = {};
    for (const [key, item] of Object.entries(value)) out[key] = key === 'accessTokenValue' ? MASK : redactJSON(item);
    return out;
  }
  return value;
}
