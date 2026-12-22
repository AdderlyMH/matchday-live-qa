/**
 * What Grafana reads: the numbers of the dashboard model (src/dashboard.ts),
 * flattened into table rows. Every value here was computed by the TypeScript
 * code (src/analyse.ts, src/alerts.ts, src/rollup.ts); nothing is computed
 * in SQL, so each metric keeps one definition (docs/metrics.md).
 */
import type { AlertRule } from '../config';
import type { Dashboard } from '../dashboard';
import { ratio } from '../stats';

export interface LoadInfoRow {
  source: string;
  note: string | null;
  ci_records: number;
  chaos_records: number;
  first_run: string | null;
  last_run: string | null;
  computed_at: string;
}

export interface AlertMetricRow {
  alert: string;
  metric: string;
  severity: string;
  value: number | null;
  samples: number;
  /** Shown on the dashboard only: the rules take op, threshold and min_samples from alerts.yaml. */
  op: string;
  threshold: number;
  min_samples: number;
  /** What src/alerts.ts decided: shown next to Grafana's own state, never read by a rule. */
  evaluator_status: string;
}

export interface DailyRow {
  day: string;
  series: string;
  value: number;
}

export interface FailureRow {
  created_at: string;
  run_id: number;
  attempt: number;
  branch: string | null;
  pr: number | null;
  kind: string;
  platform: string | null;
  test_or_job: string;
  message: string;
  suspected: string | null;
  human: string | null;
  label: string | null;
  knock_on: string | null;
  flaky: boolean;
  debt: boolean;
}

export interface FlakeRow {
  kind: string;
  platform: string | null;
  name: string;
  scenario: string | null;
  runs: number;
  flaky: number;
  rate: number;
}

export interface JobDurationRow {
  name: string;
  recent_n: number;
  recent_p95_s: number | null;
  previous_n: number;
  previous_p95_s: number | null;
  growth: number | null;
}

export interface GrafanaRows {
  load_info: LoadInfoRow[];
  alert_metric: AlertMetricRow[];
  daily_metric: DailyRow[];
  failure: FailureRow[];
  flake: FlakeRow[];
  job_duration: JobDurationRow[];
}

/** Daily series from the trend (rollups): the counts as stored, the two rates by src/stats.ts's ratio. */
function dailyRows(d: Dashboard): DailyRow[] {
  const out: DailyRow[] = [];
  const push = (day: string, series: string, value: number | null | undefined): void => {
    if (value !== null && value !== undefined) out.push({ day, series, value });
  };
  for (const r of d.trend) {
    push(r.date, 'main_runs', r.main_runs);
    push(r.date, 'main_green_first_attempt', r.main_green_first_attempt);
    push(r.date, 'main_pass_rate', ratio(r.main_green_first_attempt, r.main_runs));
    push(r.date, 'results', r.results);
    push(r.date, 'flaky', r.flaky);
    push(r.date, 'flake_ratio', ratio(r.flaky, r.results));
    for (const [label, n] of Object.entries(r.failures)) push(r.date, `failures_${label}`, n);
    push(r.date, 'knock_on', r.knock_on);
    push(r.date, 'debt', r.debt);
    push(r.date, 'ci_wall_p50', r.ci_wall.p50);
    push(r.date, 'ci_wall_p95', r.ci_wall.p95);
    push(r.date, 'chaos_runs', r.chaos?.runs);
    push(r.date, 'chaos_failed', r.chaos?.failed);
    push(r.date, 'ch003_p95_ms', r.chaos?.ch003_p95_ms);
  }
  return out;
}

export function grafanaRows(
  d: Dashboard,
  alerts: readonly AlertRule[],
  source: string,
): GrafanaRows {
  return {
    load_info: [
      {
        source,
        note: d.data.note,
        ci_records: d.data.ci_records,
        chaos_records: d.data.chaos_records,
        first_run: d.data.first,
        last_run: d.data.last,
        computed_at: d.generated_at,
      },
    ],
    alert_metric: d.alerts.map((a) => {
      const rule = alerts.find((r) => r.name === a.name)!;
      return {
        alert: a.name,
        metric: a.metric,
        severity: a.severity,
        value: a.value,
        samples: a.samples,
        op: a.op,
        threshold: a.threshold,
        min_samples: rule.min_samples,
        evaluator_status: a.status,
      };
    }),
    daily_metric: dailyRows(d),
    failure: d.failures.map((f) => ({
      created_at: f.created_at,
      run_id: f.run_id,
      attempt: f.attempt,
      branch: f.branch,
      pr: f.pr,
      kind: f.kind,
      platform: f.platform,
      test_or_job:
        f.kind === 'test'
          ? (f.test ?? '')
          : `job: ${f.job}${f.tests_in_message.length > 0 ? ` (tests: ${f.tests_in_message.join(', ')})` : ''}`,
      message: f.message.slice(0, 500),
      suspected: f.suspected ? `${f.suspected.label} (${f.suspected.rule})` : null,
      human: f.human ? `${f.human.label} (${f.human.who}; ${f.human.ref})` : null,
      label: f.label,
      knock_on: f.knock_on
        ? f.knock_on.map((k) => `${k.artifact} missing: ${k.job} ${k.conclusion}`).join('; ')
        : null,
      flaky: f.flaky,
      debt: f.debt,
    })),
    flake: d.flakes.map((s) => ({
      kind: s.kind,
      platform: s.platform,
      name: s.name,
      scenario: s.scenario,
      runs: s.runs,
      flaky: s.flaky,
      rate: s.rate,
    })),
    job_duration: d.durations.jobs.map((j) => ({
      name: j.name,
      recent_n: j.recent.n,
      recent_p95_s: j.recent.p95,
      previous_n: j.previous.n,
      previous_p95_s: j.previous.p95,
      growth: j.growth,
    })),
  };
}
