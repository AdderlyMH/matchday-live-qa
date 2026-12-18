/**
 * Phase 7B (R-07, docs/adr/0015): the iOS parity traces. The UI tests attach
 * each trace to the result bundle as JSON (ParityTracer.attach); `xcrun
 * xcresulttool export attachments` writes every attachment of the bundle to a
 * folder (with a manifest.json). This picks the traces out of that folder BY
 * CONTENT - a JSON object with format 1, platform "ios", a scenario and an
 * overlay - so it does not depend on how xcresulttool names the files, and
 * writes each to <out>/<scenario>[-<variant>].<v1|v2>.json, the name the
 * parity comparer (test-plan/parity) pairs on.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ConversionError } from './convert';

interface TraceHead {
  format: number;
  platform: string;
  scenario: string;
  variant: string | null;
  overlay: 'v1' | 'v2';
}

function traceHead(text: string): TraceHead | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const t = value as Record<string, unknown>;
  const ok =
    t.format === 1 &&
    t.platform === 'ios' &&
    typeof t.scenario === 'string' &&
    (t.variant === null || typeof t.variant === 'string') &&
    (t.overlay === 'v1' || t.overlay === 'v2');
  return ok ? (t as unknown as TraceHead) : null;
}

/** Writes every iOS trace in [exportDir] to [outDir]; returns the file names written, sorted. */
export function collectParityTraces(exportDir: string, outDir: string): string[] {
  const written = new Map<string, string>();
  for (const name of readdirSync(exportDir).sort()) {
    // Any name: what xcresulttool calls an exported file is not part of the contract; images are skipped.
    if (name === 'manifest.json' || /\.(png|jpe?g|heic|mov|mp4)$/i.test(name)) continue;
    const text = readFileSync(path.join(exportDir, name), 'utf8');
    const head = traceHead(text);
    if (!head) continue;
    const file = `${head.variant === null ? head.scenario : `${head.scenario}-${head.variant}`}.${head.overlay}.json`;
    if (written.has(file)) {
      throw new ConversionError(
        `xcresult-to-junit: two parity traces for ${file} (${written.get(file)} and ${name}): one run each`,
      );
    }
    written.set(file, name);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, file), text.endsWith('\n') ? text : `${text}\n`);
  }
  return [...written.keys()].sort();
}
