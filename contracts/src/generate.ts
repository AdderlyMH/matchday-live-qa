/**
 * Generates the committed JSON Schemas from the providers' zod schemas with
 * zod's own toJSONSchema (draft 2020-12). Pure: returns file name -> text.
 */
import { z } from 'zod';
import { isObject, stableStringify } from './json';
import type { Json, JsonObject } from './json';
import { CONTRACTS } from './registry';
import type { ContractEntry } from './registry';
import { INFO_KEYWORD } from './info';
import type { ContractInfo, Variant } from './info';

export function fileName(entry: ContractEntry, variant: Variant): string {
  return variant === 'strict' ? `${entry.name}.json` : `${entry.name}.loose.json`;
}

/**
 * The consumer-side twin: every `additionalProperties: false` removed, so an
 * unknown field is accepted anywhere. Everything else (types, enums,
 * required) stays as the provider promises.
 */
export function loosen(schema: Json): Json {
  if (Array.isArray(schema)) return schema.map(loosen);
  if (!isObject(schema)) return schema;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'additionalProperties' && value === false) continue;
    out[key] = loosen(value);
  }
  return out;
}

function toJsonSchema(entry: ContractEntry): JsonObject {
  // Sent: what the provider outputs. Received: what a client may send (before any transform).
  const io = entry.direction === 'sent' ? 'output' : 'input';
  return z.toJSONSchema(entry.schema, { io, target: 'draft-2020-12' }) as JsonObject;
}

function annotate(schema: JsonObject, entry: ContractEntry, variant: Variant): JsonObject {
  const info: ContractInfo = {
    provider: entry.provider,
    transport: entry.transport,
    direction: entry.direction,
    variant,
  };
  return {
    ...schema,
    title: variant === 'strict' ? entry.name : `${entry.name} (loose)`,
    description:
      variant === 'strict'
        ? entry.description
        : `${entry.description} Consumer-side: unknown fields allowed.`,
    [INFO_KEYWORD]: info as unknown as JsonObject,
  };
}

/** Every contract file, by file name, in the committed form. */
export function generateSchemas(
  entries: readonly ContractEntry[] = CONTRACTS,
): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of entries) {
    const strict = toJsonSchema(entry);
    files.set(fileName(entry, 'strict'), stableStringify(annotate(strict, entry, 'strict')));
    if (entry.loose) {
      const loose = loosen(strict) as JsonObject;
      files.set(fileName(entry, 'loose'), stableStringify(annotate(loose, entry, 'loose')));
    }
  }
  return new Map([...files].sort(([a], [b]) => a.localeCompare(b)));
}

export interface DriftReport {
  changed: string[];
  missing: string[];
  extra: string[];
}

/** Compares generated files with what is on disk (`onDisk`: file name -> text). */
export function findDrift(
  generated: ReadonlyMap<string, string>,
  onDisk: ReadonlyMap<string, string>,
): DriftReport {
  const changed: string[] = [];
  const missing: string[] = [];
  for (const [name, text] of generated) {
    const disk = onDisk.get(name);
    if (disk === undefined) missing.push(name);
    else if (disk.replace(/\r\n/g, '\n') !== text) changed.push(name);
  }
  const extra = [...onDisk.keys()].filter((name) => !generated.has(name));
  return { changed, missing, extra };
}

export function hasDrift(report: DriftReport): boolean {
  return report.changed.length + report.missing.length + report.extra.length > 0;
}

export const REGENERATE_HINT = 'run npm run contracts:generate and commit contracts/schemas';

export function describeDrift(report: DriftReport): string {
  const lines = ['contracts/schemas is out of date with the providers’ zod schemas:'];
  for (const name of report.changed) lines.push(`  changed: ${name}`);
  for (const name of report.missing) lines.push(`  missing: ${name}`);
  for (const name of report.extra) lines.push(`  not generated any more: ${name}`);
  lines.push(`Fix: ${REGENERATE_HINT}.`);
  return lines.join('\n');
}
