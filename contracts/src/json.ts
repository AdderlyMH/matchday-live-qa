/** JSON values and JSON Schema nodes, and a stable writer for committed files. */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };
/** A JSON Schema node: an object, or `true`/`false`. */
export type SchemaNode = JsonObject | boolean;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Object keys sorted at every depth; arrays keep their order, except
 * `required`, which is a set and is sorted too.
 */
export function sortKeys(value: Json, key?: string): Json {
  if (Array.isArray(value)) {
    const items = value.map((v) => sortKeys(v));
    return key === 'required' && items.every((i) => typeof i === 'string')
      ? [...items].sort()
      : items;
  }
  if (!isObject(value)) return value;
  const out: JsonObject = {};
  for (const k of Object.keys(value).sort()) out[k] = sortKeys(value[k]!, k);
  return out;
}

/** The committed form: sorted keys, two-space indent, LF, one trailing newline. */
export function stableStringify(value: Json): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

/** Same value, independent of key order (used to compare schemas). */
export function canonical(value: Json | undefined): string {
  return value === undefined ? 'undefined' : JSON.stringify(sortKeys(value));
}
