/**
 * Compares a documented example with what a provider really sent: the same
 * keys at every depth, the same JSON type at every leaf, and the same value
 * for the fields clients switch on. Other values may differ (a run number, a
 * count), because the example documents the shape, not one run.
 */
import { isObject } from './json';
import type { Json } from './json';

/** Fields whose value is part of the shape: a client branches on them. */
export const DISCRIMINATORS: readonly string[] = ['type', 'state', 'error'];

function jsonType(value: Json): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return 'number';
  return typeof value;
}

function at(path: string, key: string | number): string {
  return typeof key === 'number' ? `${path}[${key}]` : `${path}.${key}`;
}

/** Every difference, one line each (`$.event.payload: missing key poll_id`). Empty: same shape. */
export function shapeDifferences(expected: Json, actual: Json, path = '$'): string[] {
  const te = jsonType(expected);
  const ta = jsonType(actual);
  if (te !== ta) return [`${path}: expected ${te}, got ${ta}`];

  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length === 0) return [];
    if (actual.length === 0) return [`${path}: expected items, got an empty array`];
    // Every real item must look like the example's item in the same place (or its last one).
    return actual.flatMap((item, i) =>
      shapeDifferences(expected[Math.min(i, expected.length - 1)]!, item, at(path, i)),
    );
  }

  if (isObject(expected) && isObject(actual)) {
    const out: string[] = [];
    for (const key of Object.keys(expected)) {
      if (!(key in actual)) out.push(`${path}: missing key ${key}`);
    }
    for (const key of Object.keys(actual)) {
      if (!(key in expected)) out.push(`${path}: unexpected key ${key}`);
    }
    for (const key of Object.keys(expected)) {
      if (!(key in actual)) continue;
      const e = expected[key]!;
      const a = actual[key]!;
      if (DISCRIMINATORS.includes(key) && typeof e === 'string' && e !== a) {
        out.push(`${at(path, key)}: expected ${JSON.stringify(e)}, got ${JSON.stringify(a)}`);
        continue;
      }
      out.push(...shapeDifferences(e, a, at(path, key)));
    }
    return out;
  }
  return [];
}

/** True when every discriminator string in `expected` (at any depth) has the same value in `actual`. */
export function sameDiscriminators(expected: Json, actual: Json): boolean {
  if (isObject(expected)) {
    if (!isObject(actual)) return false;
    return Object.entries(expected).every(([key, e]) => {
      const a = actual[key];
      if (DISCRIMINATORS.includes(key) && typeof e === 'string') return a === e;
      return a === undefined || !(isObject(e) || Array.isArray(e)) || sameDiscriminators(e, a);
    });
  }
  return true;
}

/** The first message in `produced` with the same discriminators as `expected`. */
export function pickMessage(expected: Json, produced: readonly Json[]): Json | undefined {
  return produced.find((message) => sameDiscriminators(expected, message));
}
