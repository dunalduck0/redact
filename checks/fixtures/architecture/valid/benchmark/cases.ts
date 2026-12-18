// Fixture Cases double: structurally valid, not the product.
export interface Target {
  readonly id: string;
  readonly kind: 'field' | 'span';
  readonly path: readonly (string | number)[];
  readonly start?: number;
  readonly end?: number;
}

export type Case = {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly category: string;
  readonly input: unknown;
  readonly expected: unknown;
  readonly targets: readonly Target[];
};

export function assertJson(value: unknown): void {
  if (value === undefined || typeof value === 'function' || typeof value === 'bigint' || typeof value === 'symbol') {
    throw new TypeError('value is not JSON');
  }
}

export function parseCases(raw: unknown): readonly Case[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new TypeError('corpus must be a nonempty array');
  for (const entry of raw) assertJson(entry);
  return raw as Case[];
}
