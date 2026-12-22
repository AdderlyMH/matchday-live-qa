import type { HumanLabel, Rule } from './config';
import {
  chaosFailed,
  failures,
  jobSamples,
  mainPassRate,
  observe,
  runOutcomes,
  suiteTotals,
  wallTimes,
} from './analyse';
import type { Spread } from './stats';
import { spread } from './stats';
import type { ChaosRecord, CiRecord, Label, Platform } from './types';
import { PLATFORMS } from './types';

export const ROLLUP_SCHEMA = 'matchday.metrics.rollup/1';

/**
 * What one UTC day keeps after its raw records are pruned (90 days): enough
 * for the long trends (durations, flake ratio, labels, chaos), nothing per
 * test (a per-test history older than 90 days is not kept).
 */
export interface Rollup {
  schema: typeof ROLLUP_SCHEMA;
  date: string;
  main_runs: number;
  main_green_first_attempt: number;
  /** Run attempts recorded that day. */
  attempts: number;
  /** (test or job, run) results, and how many of them were flaky. */
  results: number;
  flaky: number;
  /** Failures by label (human, else suspected); knock-ons are not among them. */
  failures: Record<Label | 'unlabelled', number>;
  /** plan-check and parity failures that are knock-ons of a job that did not succeed (absent in rollups written before 8B). */
  knock_on?: number;
  debt: number;
  jobs: Record<string, Spread>;
  suites: Partial<Record<Platform, Spread>>;
  ci_wall: Spread;
  chaos: { runs: number; failed: number; ch003_p95_ms: number | null } | null;
}

const dayOf = (iso: string): string => iso.slice(0, 10);

/**
 * The rollup of `date`. `ci` may hold other days too: a flake by sha is
 * found across days, then only the day's runs are counted.
 */
export function rollupDay(
  date: string,
  ci: readonly CiRecord[],
  chaos: readonly ChaosRecord[],
  rules: readonly Rule[],
  labels: readonly HumanLabel[],
  now: Date,
): Rollup {
  const outcomes = runOutcomes(observe(ci));
  const day = ci.filter((r) => dayOf(r.created_at) === date);
  const dayOutcomes = outcomes.filter((o) => dayOf(o.created_at) === date);
  const items = failures(ci, outcomes, rules, labels, now).filter(
    (f) => dayOf(f.created_at) === date,
  );
  const counts: Record<Label | 'unlabelled', number> = {
    product: 0,
    test: 0,
    environment: 0,
    infra: 0,
    unlabelled: 0,
  };
  for (const f of items) if (f.knock_on === null) counts[f.label ?? 'unlabelled'] += 1;
  const main = mainPassRate(day, Number.MAX_SAFE_INTEGER);
  const suites: Partial<Record<Platform, Spread>> = {};
  for (const p of PLATFORMS) {
    const totals = suiteTotals(day, p);
    if (totals.length > 0) suites[p] = spread(totals);
  }
  const dayChaos = chaos.filter((r) => dayOf(r.created_at) === date);
  const p95s = dayChaos.map((r) => r.ch003_p95_ms).filter((n): n is number => n !== null);
  return {
    schema: ROLLUP_SCHEMA,
    date,
    main_runs: main.runs,
    main_green_first_attempt: main.green,
    attempts: day.length,
    results: dayOutcomes.length,
    flaky: dayOutcomes.filter((o) => o.outcome === 'flaky').length,
    failures: counts,
    knock_on: items.filter((f) => f.knock_on !== null).length,
    debt: items.filter((f) => f.debt).length,
    jobs: Object.fromEntries(
      [...jobSamples(day)]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, values]) => [name, spread(values)]),
    ),
    suites,
    ci_wall: spread(wallTimes(day)),
    chaos:
      dayChaos.length === 0
        ? null
        : {
            runs: dayChaos.length,
            failed: dayChaos.filter(chaosFailed).length,
            ch003_p95_ms: p95s.length > 0 ? Math.max(...p95s) : null,
          },
  };
}
