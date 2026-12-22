import type { AlertRule, HumanLabel, QuarantineEntry, Rule } from './config';
import {
  chaosView,
  durations,
  failures,
  flakeStats,
  mainPassRate,
  observe,
  quarantineView,
  runOutcomes,
} from './analyse';
import type { ChaosRecord, CiRecord } from './types';

export interface AlertContext {
  ci: readonly CiRecord[];
  chaos: readonly ChaosRecord[];
  rules: readonly Rule[];
  labels: readonly HumanLabel[];
  quarantine: readonly QuarantineEntry[];
  now: Date;
}

export interface AlertResult {
  name: string;
  metric: AlertRule['metric'];
  severity: AlertRule['severity'];
  description: string;
  window: AlertRule['window'];
  op: AlertRule['op'];
  threshold: number;
  value: number | null;
  samples: number;
  /** firing: value <op> threshold with enough samples; insufficient: fewer than min_samples (never fires). */
  status: 'firing' | 'ok' | 'insufficient';
  firing: boolean;
  details: string[];
}

export function compare(value: number, op: AlertRule['op'], threshold: number): boolean {
  switch (op) {
    case '<':
      return value < threshold;
    case '<=':
      return value <= threshold;
    case '>':
      return value > threshold;
    case '>=':
      return value >= threshold;
  }
}

const pct = (x: number): string => `${(Math.round(x * 1000) / 10).toFixed(1)} %`;
const runsOf = (w: AlertRule['window']): number => ('runs' in w ? w.runs : Number.MAX_SAFE_INTEGER);
const daysOf = (w: AlertRule['window']): number => ('days' in w ? w.days : 90);

interface Measured {
  value: number | null;
  samples: number;
  details: (firing: boolean) => string[];
}

function measure(alert: AlertRule, ctx: AlertContext): Measured {
  switch (alert.metric) {
    case 'main_pass_rate': {
      const rate = mainPassRate(ctx.ci, runsOf(alert.window));
      return {
        value: rate.rate,
        samples: rate.runs,
        details: () => {
          const red = ctx.ci
            .filter(
              (r) =>
                r.event === 'push' && r.branch === 'main' && r.attempt === 1 && r.mutation === null,
            )
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .slice(0, rate.runs)
            .filter((r) =>
              r.jobs.some((j) =>
                ['failure', 'timed_out', 'startup_failure'].includes(j.conclusion ?? ''),
              ),
            )
            .map((r) => r.run_id)
            .sort((a, b) => a - b);
          return [
            `${rate.runs - rate.green} of the last ${rate.runs} main runs had a failed job in their first attempt: runs ${red.join(', ')}`,
          ];
        },
      };
    }
    case 'test_flake_rate_max': {
      // Tests only: a job's rate adds up the flakes of all its tests (the job rates are on the page).
      const stats = flakeStats(runOutcomes(observe(ctx.ci)), runsOf(alert.window)).filter(
        (s) => s.kind === 'test' && s.runs >= alert.min_samples,
      );
      const value = stats.length === 0 ? null : Math.max(...stats.map((s) => s.rate));
      return {
        value,
        // Enough data when at least one test or job ran min_samples times.
        samples: stats.length === 0 ? 0 : Math.max(...stats.map((s) => s.runs)),
        details: () =>
          stats
            .filter((s) => compare(s.rate, alert.op, alert.threshold))
            .map(
              (s) => `${s.platform} ${s.name}: ${s.flaky} of ${s.runs} runs flaky (${pct(s.rate)})`,
            ),
      };
    }
    case 'job_p95_growth': {
      const jobs = durations(ctx.ci, ctx.now, alert.min_samples).jobs.filter(
        (j) => j.growth !== null,
      );
      return {
        value: jobs.length === 0 ? null : Math.max(...jobs.map((j) => j.growth!)),
        samples:
          jobs.length === 0 ? 0 : Math.max(...jobs.map((j) => Math.min(j.recent.n, j.previous.n))),
        details: () =>
          jobs
            .filter((j) => compare(j.growth!, alert.op, alert.threshold))
            .map(
              (j) =>
                `${j.name}: p95 ${j.previous.p95} s -> ${j.recent.p95} s (${j.growth! >= 0 ? '+' : ''}${Math.round(j.growth! * 100)} %)`,
            ),
      };
    }
    case 'unlabelled_failure_max_age_days': {
      const debt = failures(ctx.ci, runOutcomes(observe(ctx.ci)), ctx.rules, ctx.labels, ctx.now)
        .filter((f) => f.debt && f.age_days <= daysOf(alert.window))
        .sort((a, b) => b.age_days - a.age_days);
      return {
        value: debt[0]?.age_days ?? 0,
        samples: debt.length,
        details: () =>
          debt
            .slice(0, 10)
            .map(
              (f) =>
                `run ${f.run_id} attempt ${f.attempt}, ${f.kind === 'test' ? `${f.platform} ${f.test}` : `job ${f.job}`} (${f.age_days} days): ${f.message || '(no message)'}`,
            ),
      };
    }
    case 'chaos_consecutive_failures': {
      const view = chaosView(ctx.chaos);
      const nightly = ctx.chaos
        .filter((r) => r.event === 'schedule')
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return {
        value: view.consecutiveNightlyFailures,
        samples: Math.min(view.nightlyRuns, runsOf(alert.window)),
        details: () => [
          `failed nightly runs, newest first: ${nightly
            .slice(0, view.consecutiveNightlyFailures)
            .map((r) => r.run_id)
            .join(', ')}`,
        ],
      };
    }
    case 'quarantine_expired': {
      const expired = quarantineView(ctx.quarantine, [], ctx.now).entries.filter((e) => e.expired);
      return {
        value: expired.length,
        samples: ctx.quarantine.length,
        details: () =>
          expired.map(
            (e) =>
              `${e.scenario} on ${e.platform} expired ${e.expires} (owner ${e.owner}, ${e.issue})`,
          ),
      };
    }
  }
}

/** Evaluates every rule of alerts.yaml against the history. */
export function evaluateAlerts(alerts: readonly AlertRule[], ctx: AlertContext): AlertResult[] {
  return alerts.map((alert) => {
    const m = measure(alert, ctx);
    const status: AlertResult['status'] =
      m.value === null || m.samples < alert.min_samples
        ? 'insufficient'
        : compare(m.value, alert.op, alert.threshold)
          ? 'firing'
          : 'ok';
    return {
      name: alert.name,
      metric: alert.metric,
      severity: alert.severity,
      description: alert.description,
      window: alert.window,
      op: alert.op,
      threshold: alert.threshold,
      value: m.value,
      samples: m.samples,
      status,
      firing: status === 'firing',
      details: status === 'firing' ? m.details(true) : [],
    };
  });
}
