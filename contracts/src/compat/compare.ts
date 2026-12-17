/**
 * Compares two sets of contract schemas (base and head) file by file and
 * classifies every change. Loose twins are skipped: they are derived from the
 * strict files, so their changes would only repeat the same findings.
 */
import { isObject } from '../json';
import type { Json } from '../json';
import type { Direction } from '../info';
import { classify, diffSchemas } from './diff';
import type { ClassifiedChange } from './diff';

export interface FileReport {
  file: string;
  direction: Direction;
  changes: ClassifiedChange[];
}

export function isLooseFile(file: string): boolean {
  return file.endsWith('.loose.json');
}

/** The direction a generated file declares in its `x-contract` annotation. */
export function directionOf(schema: Json, file: string): Direction {
  const info = isObject(schema) ? schema['x-contract'] : undefined;
  const direction = isObject(info) ? info.direction : undefined;
  if (direction !== 'sent' && direction !== 'received') {
    throw new Error(`${file}: no x-contract.direction (sent or received); regenerate it`);
  }
  return direction;
}

function parse(file: string, text: string): Json {
  try {
    return JSON.parse(text) as Json;
  } catch (error) {
    throw new Error(`${file}: not JSON (${(error as Error).message})`, { cause: error });
  }
}

/** Every changed file with its classified changes, in file name order. */
export function compareSchemaSets(
  base: ReadonlyMap<string, string>,
  head: ReadonlyMap<string, string>,
): FileReport[] {
  const files = [...new Set([...base.keys(), ...head.keys()])]
    .filter((f) => !isLooseFile(f))
    .sort();
  const reports: FileReport[] = [];
  for (const file of files) {
    const b = base.get(file);
    const h = head.get(file);
    if (b === undefined && h !== undefined) {
      const direction = directionOf(parse(file, h), file);
      reports.push({
        file,
        direction,
        changes: [
          classify({ kind: 'schema-added', path: '(root)', detail: 'new schema' }, direction),
        ],
      });
    } else if (b !== undefined && h === undefined) {
      const direction = directionOf(parse(file, b), file);
      reports.push({
        file,
        direction,
        changes: [
          classify({ kind: 'schema-removed', path: '(root)', detail: 'schema removed' }, direction),
        ],
      });
    } else if (b !== undefined && h !== undefined) {
      const before = parse(file, b);
      const after = parse(file, h);
      const direction = directionOf(after, file);
      const changes = diffSchemas(before, after).map((c) => classify(c, direction));
      if (changes.length > 0) reports.push({ file, direction, changes });
    }
  }
  return reports;
}

const LABEL: Record<ClassifiedChange['classification'], string> = {
  breaking: 'BREAKING',
  'needs-consumer-check': 'NEEDS CONSUMER CHECK',
  compatible: 'compatible',
};

export function formatReports(reports: readonly FileReport[]): string {
  if (reports.length === 0) return 'No contract changes.';
  const lines: string[] = [];
  for (const report of reports) {
    lines.push(`${report.file} (${report.direction})`);
    for (const c of report.changes) {
      lines.push(
        `  ${LABEL[c.classification].padEnd(20)} ${c.kind.padEnd(31)} ${c.path}: ${c.detail}`,
      );
    }
  }
  return lines.join('\n');
}
