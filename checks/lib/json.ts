/** JSON-tree helpers for checks: validation of finite JSON trees, deep equality, and copying. */
export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

function pathText(path: readonly (string | number)[]): string {
  return path.length === 0 ? '<root>' : path.map((segment) => (typeof segment === 'number' ? `[${segment}]` : `.${segment}`)).join('');
}

/** Returns why `value` is not a finite JSON tree, or null if it is one. */
export function jsonProblem(value: unknown): string | null {
  const ancestors = new Set<object>();
  const visit = (node: unknown, path: (string | number)[]): string | null => {
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return null;
    if (typeof node === 'number') return Number.isFinite(node) ? null : `${pathText(path)} is a non-finite number`;
    if (typeof node !== 'object') return `${pathText(path)} is ${typeof node}, not JSON`;
    if (ancestors.has(node)) return `${pathText(path)} is a cycle`;
    ancestors.add(node);
    try {
      if (Array.isArray(node)) {
        if (Object.getPrototypeOf(node) !== Array.prototype) return `${pathText(path)} is not a plain array`;
        const keys = Reflect.ownKeys(node).filter((key) => key !== 'length');
        if (keys.length !== node.length) return `${pathText(path)} is sparse or has extra properties`;
        for (let index = 0; index < node.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(node, index);
          if (!descriptor || !('value' in descriptor)) return `${pathText([...path, index])} is not a data element`;
          const problem = visit(descriptor.value, [...path, index]);
          if (problem) return problem;
        }
        return null;
      }
      const prototype = Object.getPrototypeOf(node);
      if (prototype !== Object.prototype && prototype !== null) return `${pathText(path)} is not a plain object`;
      for (const key of Reflect.ownKeys(node)) {
        if (typeof key !== 'string') return `${pathText(path)} has a symbol key`;
        const descriptor = Object.getOwnPropertyDescriptor(node, key) as PropertyDescriptor;
        if (!('value' in descriptor) || !descriptor.enumerable) return `${pathText([...path, key])} is not an enumerable data property`;
        const problem = visit(descriptor.value, [...path, key]);
        if (problem) return problem;
      }
      return null;
    } finally {
      ancestors.delete(node);
    }
  };
  return visit(value, []);
}

export function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]));
  }
  const leftKeys = Object.keys(left);
  const rightRecord = right as Record<string, unknown>;
  return leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) => Object.hasOwn(rightRecord, key) && deepEqual((left as Record<string, unknown>)[key], rightRecord[key]));
}

/** Copies a value already known to be a JSON tree. */
export function deepCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Serialization with sorted object keys, for use as a lookup key. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
