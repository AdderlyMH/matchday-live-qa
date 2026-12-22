/** Everything the page shows, computed once from the history and the rule files. */
import type { AlertRule, HumanLabel, QuarantineEntry, Rule } from './config';
import type { AlertResult } from './alerts';
import { evaluateAlerts } from './alerts';
import type {
  ChaosView,
  Durations,
  FailureItem,
  FlakeStat,
  MutationRun,
  ParityHealth,
  PassRate,
  QuarantineView,
  RunRate,
  TimeToGreen,
} from './analyse';
import {
  chaosView,
  durations,
  failures,
  flakeStats,
  mainPassRate,
  mutationRuns,
  observe,
  parityHealth,
  passRates,
  quarantineView,
  runOutcomes,
  timeToGreen,
} from './analyse';
import type { History } from './history';
import type { Rollup } from './rollup';
import { rollupDay } from './rollup';
import { DAY_MS, percentile, ratio } from './stats';
import type { Label } from './types';

export const PASS_WINDOW = 20;
export const FLAKE_WINDOW = 30;
/** Minimum samples per window before a duration rise is computed (alerts.yaml uses its own). */
export const DURATION_MIN_SAMPLES = 10;

export interface DashboardInput {
  history: History;
  rules: readonly Rule[];
  labels: readonly HumanLabel[];
  quarantine: readonly QuarantineEntry[];
  alerts: readonly AlertRule[];
  now: Date;
  /** Shown on the page: "demo data" when the history is generated. */
  dataNote: string | null;
}

export interface Dashboard {
  generated_at: string;
  data: {
    ci_records: number;
    chaos_records: number;
    backfilled: number;
    first: string | null;
    last: string | null;
    note: string | null;
    problems: string[];
  };
  summary: {
    mainPassRate: RunRate;
    flake: { flaky: number; results: number; rate: number | null };
    debt: number;
    oldestDebtDays: number | null;
    ciWallP95: number | null;
    chaos: { verdict: 'pass' | 'fail' | null; at: string | null; failedExperiments: string[] };
  };
  flakes: FlakeStat[];
  failures: FailureItem[];
  /** Failures of the last 30 days by label; knock-ons are not among them. */
  failureCounts: Record<Label | 'unlabelled', number>;
  /** Knock-on failures of the last 30 days (plan-check or parity on a missing artifact). */
  knockOn: number;
  passRates: PassRate[];
  durations: Durations;
  trend: Rollup[];
  ttg: { prs: TimeToGreen[]; medianHours: number | null; medianAttempts: number | null };
  parity: ParityHealth | null;
  mutations: MutationRun[];
  chaos: ChaosView;
  quarantine: QuarantineView;
  alerts: AlertResult[];
}

export function buildDashboard(input: DashboardInput): Dashboard {
  const { history, now } = input;
  const ci = history.ci;
  const outcomes = runOutcomes(observe(ci));
  const stats = flakeStats(outcomes, FLAKE_WINDOW);
  const items = failures(ci, outcomes, input.rules, input.labels, now);
  const debt = items.filter((f) => f.debt);
  const recentItems = items.filter((f) => f.age_days < 30);
  const failureCounts: Record<Label | 'unlabelled', number> = {
    product: 0,
    test: 0,
    environment: 0,
    infra: 0,
    unlabelled: 0,
  };
  for (const f of recentItems) if (f.knock_on === null) failureCounts[f.label ?? 'unlabelled'] += 1;

  // Days with raw records are recomputed; older days come from the stored rollups.
  const rawDays = new Set([...ci, ...history.chaos].map((r) => r.created_at.slice(0, 10)));
  const trend = [
    ...history.rollups.filter((r) => !rawDays.has(r.date)),
    ...[...rawDays].map((day) => rollupDay(day, ci, history.chaos, input.rules, input.labels, now)),
  ].sort((a, b) => a.date.localeCompare(b.date));

  const ttgAll = timeToGreen(ci);
  const ttgRecent = ttgAll.filter((t) => now.getTime() - Date.parse(t.first_run_at) <= 30 * DAY_MS);
  const greenHours = ttgRecent.map((t) => t.hours).filter((h): h is number => h !== null);
  const chaos = chaosView(history.chaos);
  const latest = chaos.latest;
  const durationView = durations(ci, now, DURATION_MIN_SAMPLES);
  const flakeTotals = stats.reduce(
    (acc, s) => ({ flaky: acc.flaky + s.flaky, results: acc.results + s.runs }),
    { flaky: 0, results: 0 },
  );
  const times = [...ci, ...history.chaos].map((r) => r.created_at).sort();

  return {
    generated_at: now.toISOString(),
    data: {
      ci_records: ci.length,
      chaos_records: history.chaos.length,
      backfilled: [...ci, ...history.chaos].filter((r) => r.source === 'backfill').length,
      first: times[0] ?? null,
      last: times.at(-1) ?? null,
      note: input.dataNote,
      problems: history.problems,
    },
    summary: {
      mainPassRate: mainPassRate(ci, PASS_WINDOW),
      flake: { ...flakeTotals, rate: ratio(flakeTotals.flaky, flakeTotals.results) },
      debt: debt.length,
      oldestDebtDays: debt.length === 0 ? null : Math.max(...debt.map((f) => f.age_days)),
      ciWallP95: durationView.ciWall.p95,
      chaos: {
        verdict:
          latest === null
            ? null
            : latest.job_conclusion === 'failure' ||
                latest.experiments.some((e) => e.verdict !== 'pass')
              ? 'fail'
              : 'pass',
        at: latest?.created_at ?? null,
        failedExperiments:
          latest?.experiments.filter((e) => e.verdict !== 'pass').map((e) => e.id) ?? [],
      },
    },
    flakes: stats.filter((s) => s.flaky > 0).slice(0, 20),
    failures: [...items].reverse(),
    failureCounts,
    knockOn: recentItems.filter((f) => f.knock_on !== null).length,
    passRates: passRates(observe(ci), PASS_WINDOW),
    durations: durationView,
    trend,
    ttg: {
      prs: [...ttgAll].reverse(),
      medianHours: percentile(greenHours, 50),
      medianAttempts: percentile(
        ttgRecent.filter((t) => t.green_at !== null).map((t) => t.attempts),
        50,
      ),
    },
    parity: parityHealth(ci),
    mutations: mutationRuns(ci),
    chaos,
    quarantine: quarantineView(input.quarantine, stats, now),
    alerts: evaluateAlerts(input.alerts, {
      ci,
      chaos: history.chaos,
      rules: input.rules,
      labels: input.labels,
      quarantine: input.quarantine,
      now,
    }),
  };
}
