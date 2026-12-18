import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

/** What plan-check reads from a live-sim scenario file. */
export interface LiveSimScenarioInfo {
  pollIds: string[];
  /** The flags it declares (`flags:`); absent when unknown. */
  flags?: string[];
}

/** What scenario files are checked against, read from the repo. */
export interface PlanContext {
  /** R-nn ids defined in docs/risk-register.md. */
  riskIds: ReadonlySet<string>;
  /** Ids from test-plan/element-ids.md; keyed ones are templates such as `poll-option--<option id>`. */
  elementIds: readonly string[];
  /** File names in live-sim/scenarios, with the poll ids each one declares. */
  liveSimScenarios: ReadonlyMap<string, LiveSimScenarioInfo>;
}

/** Risk ids of the risk register's table rows (`| R-01 | …`), in order. */
export function readRiskIds(markdown: string): Set<string> {
  return new Set([...markdown.matchAll(/^\|\s*(R-\d{2})\s*\|/gm)].map((m) => m[1]!));
}

/** The backticked id in the first column of element-ids.md table rows. */
export function readElementIds(markdown: string): string[] {
  return [...markdown.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((m) => m[1]!);
}

/** Every live-sim scenario file and the poll ids it declares (read loosely: live-sim validates them). */
export function readLiveSimScenarios(dir: string): Map<string, LiveSimScenarioInfo> {
  const out = new Map<string, LiveSimScenarioInfo>();
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()) {
    let pollIds: string[] = [];
    let flags: string[] = [];
    try {
      const doc = parse(readFileSync(path.join(dir, file), 'utf8')) as {
        polls?: { id?: unknown }[];
        flags?: Record<string, unknown>;
      } | null;
      pollIds = (doc?.polls ?? [])
        .map((p) => p.id)
        .filter((id): id is string => typeof id === 'string');
      flags = Object.keys(doc?.flags ?? {});
    } catch {
      // A broken live-sim scenario is live-sim's own test failure; the file still exists.
    }
    out.set(file, { pollIds, flags });
  }
  return out;
}
