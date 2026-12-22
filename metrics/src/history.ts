/**
 * The history on the metrics-data branch (docs/metrics.md, "Storage"):
 *
 *   records/ci/<YYYY-MM-DD>/<run id>-<attempt>.json      raw records, 90 days
 *   records/chaos/<YYYY-MM-DD>/<run id>-<attempt>.json   raw records, 90 days
 *   rollups/<YYYY-MM-DD>.json                            one per day, 730 days
 *
 * The day is the run's creation day (UTC), so pruning removes whole folders.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HumanLabel, Rule } from './config';
import type { Rollup } from './rollup';
import { ROLLUP_SCHEMA, rollupDay } from './rollup';
import { DAY_MS } from './stats';
import type { AnyRecord, ChaosRecord, CiRecord } from './types';
import { parseRecord } from './types';

export const RAW_DAYS = 90;
export const ROLLUP_DAYS = 730;

export interface History {
  ci: CiRecord[];
  chaos: ChaosRecord[];
  rollups: Rollup[];
  /** Files that could not be read: reported, never fatal. */
  problems: string[];
}

export function recordPath(
  record: Pick<AnyRecord, 'kind' | 'created_at' | 'run_id' | 'attempt'>,
): string {
  return `records/${record.kind}/${record.created_at.slice(0, 10)}/${record.run_id}-${record.attempt}.json`;
}

function findRecord(
  dir: string,
  kind: 'ci' | 'chaos',
  runId: number,
  attempt: number,
): string | null {
  const base = join(dir, 'records', kind);
  if (!existsSync(base)) return null;
  for (const day of readdirSync(base)) {
    const file = join(base, day, `${runId}-${attempt}.json`);
    if (existsSync(file)) return file;
  }
  return null;
}

export function hasRecord(
  dir: string,
  kind: 'ci' | 'chaos',
  runId: number,
  attempt: number,
): { exists: boolean; source: 'live' | 'backfill' | null } {
  const file = findRecord(dir, kind, runId, attempt);
  if (!file) return { exists: false, source: null };
  const source = (JSON.parse(readFileSync(file, 'utf8')) as { source?: unknown }).source;
  return { exists: true, source: source === 'live' ? 'live' : 'backfill' };
}

/**
 * Stores a record. A live record (written by the run itself, with JUnit)
 * replaces a backfilled one; a backfilled record never replaces a live one.
 */
export function writeRecord(dir: string, record: AnyRecord): 'added' | 'replaced' | 'kept' {
  const existing = findRecord(dir, record.kind, record.run_id, record.attempt);
  if (existing) {
    const old = JSON.parse(readFileSync(existing, 'utf8')) as { source?: unknown };
    if (old.source === 'live' && record.source === 'backfill') return 'kept';
    rmSync(existing);
  }
  const file = join(dir, recordPath(record));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(record)}\n`);
  return existing ? 'replaced' : 'added';
}

function listJson(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((p) => p.replace(/\\/g, '/'))
    .filter((p) => p.endsWith('.json'))
    .sort();
}

export function loadHistory(dir: string): History {
  const history: History = { ci: [], chaos: [], rollups: [], problems: [] };
  for (const rel of listJson(join(dir, 'records')).map((p) => `records/${p}`)) {
    try {
      const record = parseRecord(JSON.parse(readFileSync(join(dir, rel), 'utf8')));
      if (record.kind === 'ci') history.ci.push(record);
      else history.chaos.push(record);
    } catch (error) {
      history.problems.push(`${rel}: ${(error as Error).message.split('\n')[0]}`);
    }
  }
  for (const rel of listJson(join(dir, 'rollups')).map((p) => `rollups/${p}`)) {
    try {
      const rollup = JSON.parse(readFileSync(join(dir, rel), 'utf8')) as { schema?: unknown };
      if (rollup.schema !== ROLLUP_SCHEMA) throw new Error(`not a ${ROLLUP_SCHEMA} rollup`);
      history.rollups.push(rollup as Rollup);
    } catch (error) {
      history.problems.push(`${rel}: ${(error as Error).message.split('\n')[0]}`);
    }
  }
  return history;
}

const cutoff = (now: Date, days: number): string =>
  new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10);

/** Deletes raw day folders older than `rawDays` days and rollups older than `rollupDays` days. Returns what it removed. */
export function prune(
  dir: string,
  now: Date,
  rawDays = RAW_DAYS,
  rollupDays = ROLLUP_DAYS,
): string[] {
  const removed: string[] = [];
  const rawCut = cutoff(now, rawDays);
  for (const kind of ['ci', 'chaos']) {
    const base = join(dir, 'records', kind);
    if (!existsSync(base)) continue;
    for (const day of readdirSync(base)) {
      if (day < rawCut) {
        rmSync(join(base, day), { recursive: true, force: true });
        removed.push(`records/${kind}/${day}`);
      }
    }
  }
  const rollupCut = cutoff(now, rollupDays);
  const rollups = join(dir, 'rollups');
  if (existsSync(rollups)) {
    for (const file of readdirSync(rollups)) {
      if (file.slice(0, 10) < rollupCut) {
        rmSync(join(rollups, file));
        removed.push(`rollups/${file}`);
      }
    }
  }
  return removed;
}

/** Recomputes the rollup of every day that still has raw records. */
export function writeRollups(
  dir: string,
  history: History,
  rules: readonly Rule[],
  labels: readonly HumanLabel[],
  now: Date,
): string[] {
  const days = [
    ...new Set([...history.ci, ...history.chaos].map((r) => r.created_at.slice(0, 10))),
  ].sort();
  mkdirSync(join(dir, 'rollups'), { recursive: true });
  return days.map((day) => {
    const rel = `rollups/${day}.json`;
    writeFileSync(
      join(dir, rel),
      `${JSON.stringify(rollupDay(day, history.ci, history.chaos, rules, labels, now))}\n`,
    );
    return rel;
  });
}
