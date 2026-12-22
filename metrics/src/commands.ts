/**
 * The command line (main.ts wires it to process.argv and the environment):
 *
 *   record        --out <file> [--junit-root reports/junit]   this CI run attempt's record (never fails)
 *   record-chaos  --out <file> --summary <summary.json>         this chaos run's record (never fails)
 *   collect       --data <dir> [--days 3] [--backfill] [--budget 900]
 *   site          [--data <dir>] [--out reports/metrics-site] [--repo-url <url>]
 *   alerts        [--data <dir>] [--dry-run] [--json <file>] [--dashboard-url <url>]
 *   grafana-generate | grafana-check | grafana-load [--data <dir>] | grafana-parity [--data <dir>]
 *                 | grafana-mutations [--only a,b]   (src/grafana/commands.ts, phase 8B)
 *
 * Without --data, site and alerts use generated demo data (refused in CI).
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AlertResult } from './alerts';
import type { ActionsApi } from './collect';
import { collect, liveChaosRecord, liveCiRecord } from './collect';
import { loadAlerts, loadLabels, loadQuarantine, loadRules } from './config';
import type { DashboardInput } from './dashboard';
import { buildDashboard } from './dashboard';
import { demoHistory } from './demo';
import type { History } from './history';
import { loadHistory, prune, writeRollups } from './history';
import * as grafana from './grafana/commands';
import type { IssueApi } from './issues';
import { ALERT_LABEL, planIssues, syncIssues } from './issues';
import { renderSite } from './site/render';
import type { AnyRecord } from './types';

export interface Deps {
  env: Record<string, string | undefined>;
  now: Date;
  out: (line: string) => void;
  /** The repository root (metrics/ and test-plan/ are under it). */
  repoRoot: string;
  makeApi: (token: string, repo: string, budget: number) => ActionsApi & IssueApi;
}

type Args = Record<string, string | true>;

/** The README of the metrics-data branch (written by every collection). */
export const DATA_README = [
  '# metrics-data',
  '',
  'The quality-metrics history of this repository, written by .github/workflows/metrics.yml. Do not edit by hand:',
  'every update replaces this branch with one new commit (force push), so the branch holds the current history only.',
  '',
  '- records/ci/<day>/<run id>-<attempt>.json and records/chaos/...: one record per run attempt, kept 90 days',
  '- rollups/<day>.json: one summary per day, kept 730 days',
  '- meta.json: when it was last updated',
  '',
  'What a record holds, and why: docs/metrics.md and docs/adr/0016-quality-metrics.md on main.',
  '',
].join('\n');

export function parseArgs(argv: readonly string[]): { command: string; args: Args } {
  const [command = 'help', ...rest] = argv;
  const args: Args = {};
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument ${key}`);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) args[key.slice(2)] = true;
    else {
      args[key.slice(2)] = next;
      i++;
    }
  }
  return { command, args };
}

const str = (args: Args, key: string): string | null =>
  typeof args[key] === 'string' ? args[key] : null;

function summary(deps: Deps, markdown: string): void {
  const file = deps.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value)}\n`);
}

function recordSummary(title: string, record: AnyRecord | null, problems: string[]): string {
  const lines = [`### ${title}`, ''];
  if (record) {
    lines.push(
      record.kind === 'ci'
        ? `Run ${record.run_id} attempt ${record.attempt}: ${record.jobs.length} jobs, ${record.tests.length} scenario test results (JUnit: ${Object.entries(
            record.junit,
          )
            .map(([p, s]) => `${p} ${s}`)
            .join(', ')}).`
        : `Run ${record.run_id} attempt ${record.attempt}: ${record.experiments.length} experiments, CH-003 p95 ${record.ch003_p95_ms ?? 'n/a'} ms.`,
    );
  }
  const all = [...(record?.problems ?? []), ...problems];
  if (all.length > 0)
    lines.push(
      '',
      'The recorder had problems (the run is not affected; the collector rebuilds what is missing from the API):',
      '',
      ...all.map((p) => `- ${p}`),
    );
  return lines.join('\n');
}

/** The record steps never fail the run: every problem goes to the job summary and the exit code is 0. */
async function record(kind: 'ci' | 'chaos', args: Args, deps: Deps): Promise<number> {
  const title =
    kind === 'ci' ? 'Metrics record (this run attempt)' : 'Metrics record (this chaos run)';
  try {
    const out = str(args, 'out');
    const runId = Number(deps.env.GITHUB_RUN_ID);
    const attempt = Number(deps.env.GITHUB_RUN_ATTEMPT ?? '1');
    const token = deps.env.GITHUB_TOKEN;
    const repo = deps.env.GITHUB_REPOSITORY;
    if (!out || !Number.isInteger(runId) || runId <= 0 || !token || !repo) {
      throw new Error('needs --out and GITHUB_RUN_ID, GITHUB_TOKEN and GITHUB_REPOSITORY');
    }
    const api = deps.makeApi(token, repo, 60);
    const result =
      kind === 'ci'
        ? await liveCiRecord({
            api,
            runId,
            attempt,
            junitRoot: str(args, 'junit-root') ?? 'reports/junit',
            mutation: deps.env.METRICS_MUTATION ?? '',
            prFromEvent: Number(deps.env.METRICS_PR) || null,
            now: deps.now,
          })
        : await liveChaosRecord({
            api,
            runId,
            attempt,
            summaryFile: str(args, 'summary') ?? 'chaos/reports/summary.json',
            jobStatus: deps.env.JOB_STATUS ?? '',
            now: deps.now,
          });
    writeJson(out, result);
    deps.out(`wrote ${out}`);
    summary(deps, recordSummary(title, result, []));
  } catch (error) {
    deps.out(`metrics record skipped: ${(error as Error).message}`);
    summary(deps, recordSummary(title, null, [(error as Error).message]));
  }
  return 0;
}

function ruleFiles(deps: Deps) {
  const metrics = join(deps.repoRoot, 'metrics');
  return {
    rules: loadRules(join(metrics, 'classification.yaml')),
    labels: loadLabels(join(metrics, 'labels.yaml')),
    alerts: loadAlerts(join(metrics, 'alerts.yaml')),
    quarantine: loadQuarantine(join(deps.repoRoot, 'test-plan', 'quarantine.yaml')),
  };
}

function historyFrom(args: Args, deps: Deps): { history: History; note: string | null } {
  const data = str(args, 'data');
  if (data) return { history: loadHistory(data), note: null };
  if (deps.env.GITHUB_ACTIONS === 'true')
    throw new Error('--data is required in GitHub Actions (demo data is for local runs only)');
  deps.out('no --data: using generated DEMO data (src/demo.ts)');
  return {
    history: demoHistory(deps.now),
    note: 'DEMO DATA: generated by metrics/src/demo.ts, not from CI. Run with --data <history folder> for real numbers.',
  };
}

function repoUrl(args: Args, deps: Deps): string | null {
  const given = str(args, 'repo-url');
  if (given) return given;
  return deps.env.GITHUB_SERVER_URL && deps.env.GITHUB_REPOSITORY
    ? `${deps.env.GITHUB_SERVER_URL}/${deps.env.GITHUB_REPOSITORY}`
    : null;
}

async function collectCommand(args: Args, deps: Deps): Promise<number> {
  const data = str(args, 'data');
  const token = deps.env.GITHUB_TOKEN;
  const repo = deps.env.GITHUB_REPOSITORY;
  if (!data || !token || !repo) {
    deps.out('collect needs --data and GITHUB_TOKEN and GITHUB_REPOSITORY');
    return 2;
  }
  const backfill = args.backfill === true || args.backfill === 'true';
  const days = Number(str(args, 'days') ?? (backfill ? 90 : 3));
  const api = deps.makeApi(token, repo, Number(str(args, 'budget') ?? 900));
  const report = await collect(api, data, { days, now: deps.now });
  const files = ruleFiles(deps);
  // Roll up every day that has raw records BEFORE pruning, so a day is never lost.
  writeRollups(data, loadHistory(data), files.rules, files.labels, deps.now);
  const removed = prune(data, deps.now);
  const history = loadHistory(data);
  writeFileSync(join(data, 'README.md'), DATA_README);
  writeJson(join(data, 'meta.json'), {
    schema: 'matchday.metrics.meta/1',
    updated_at: deps.now.toISOString(),
    ci_records: history.ci.length,
    chaos_records: history.chaos.length,
    rollups: history.rollups.length,
  });
  const lines = [
    `### Metrics collection (${backfill ? `backfill, ${days} days` : `last ${days} days`})`,
    '',
    `Record artifacts read: ${report.live}. Attempts rebuilt from the API: ${report.backfilled}. Already recorded: ${report.skipped}. Pull requests found for pull-request records: ${report.prs_resolved}. API requests: ${report.requests}.`,
    `History now: ${history.ci.length} CI and ${history.chaos.length} chaos records; ${removed.length} folders or files pruned (raw 90 days, rollups 730 days).`,
    ...(report.partial
      ? [
          '',
          '**Stopped early (request budget). Run the collector again to continue: recorded attempts are skipped.**',
        ]
      : []),
    ...(report.problems.length > 0 || history.problems.length > 0
      ? [
          '',
          'Problems:',
          '',
          ...[...report.problems, ...history.problems].slice(0, 30).map((p) => `- ${p}`),
        ]
      : []),
  ];
  lines.forEach((l) => deps.out(l));
  summary(deps, lines.join('\n'));
  return 0;
}

function siteCommand(args: Args, deps: Deps): number {
  const { history, note } = historyFrom(args, deps);
  const files = ruleFiles(deps);
  const dashboard = buildDashboard({ history, ...files, now: deps.now, dataNote: note });
  const out = str(args, 'out') ?? join(deps.repoRoot, 'reports', 'metrics-site');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'index.html'), renderSite(dashboard, { repoUrl: repoUrl(args, deps) }));
  writeJson(join(out, 'dashboard.json'), dashboard);
  deps.out(
    `wrote ${join(out, 'index.html')} (${history.ci.length} CI and ${history.chaos.length} chaos records)`,
  );
  return 0;
}

function describe(r: AlertResult): string {
  const value = r.value === null ? 'n/a' : String(Math.round(r.value * 1000) / 1000);
  return `${r.status.toUpperCase().padEnd(12)} ${r.name}: ${r.metric} = ${value} (fires when ${r.op} ${r.threshold}; ${r.samples} samples)`;
}

async function alertsCommand(args: Args, deps: Deps): Promise<number> {
  const { history } = historyFrom(args, deps);
  const files = ruleFiles(deps);
  const results = buildDashboard({ history, ...files, now: deps.now, dataNote: null }).alerts;
  const json = str(args, 'json');
  if (json) writeJson(json, results);
  for (const r of results) {
    deps.out(describe(r));
    for (const d of r.details) deps.out(`             - ${d}`);
  }
  const dashboardUrl = str(args, 'dashboard-url');
  const runUrl =
    deps.env.GITHUB_RUN_ID && deps.env.GITHUB_REPOSITORY
      ? `${deps.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${deps.env.GITHUB_REPOSITORY}/actions/runs/${deps.env.GITHUB_RUN_ID}`
      : null;
  const options = { now: deps.now, dashboardUrl, runUrl };
  if (args['dry-run']) {
    deps.out('');
    deps.out(
      `DRY RUN: GitHub is not called. Existing ${ALERT_LABEL} issues are not read, so this is the plan against no open issue:`,
    );
    for (const step of planIssues(results, [], options))
      deps.out(`  ${step.action.padEnd(6)} ${step.alert}: ${step.reason}`);
    return 0;
  }
  const token = deps.env.GITHUB_TOKEN;
  const repo = deps.env.GITHUB_REPOSITORY;
  if (!token || !repo) {
    deps.out('alerts needs GITHUB_TOKEN and GITHUB_REPOSITORY (or --dry-run)');
    return 2;
  }
  const actions = await syncIssues(results, deps.makeApi(token, repo, 100), options);
  const lines = [
    '### Quality alerts',
    '',
    '| alert | status | issue action |',
    '|---|---|---|',
    ...actions.map(
      (a) =>
        `| ${a.alert} | ${results.find((r) => r.name === a.alert)?.status} | ${a.action}${a.issue ? ` #${a.issue}` : ''} (${a.reason}) |`,
    ),
  ];
  lines.forEach((l) => deps.out(l));
  summary(deps, lines.join('\n'));
  return 0;
}

function grafanaDeps(deps: Deps): grafana.GrafanaDeps {
  return {
    env: deps.env,
    now: deps.now,
    out: deps.out,
    repoRoot: deps.repoRoot,
    input: (data): { input: DashboardInput; source: string } => {
      const { history, note } = historyFrom(data ? { data } : {}, deps);
      return {
        input: { history, ...ruleFiles(deps), now: deps.now, dataNote: note },
        source: data ? `metrics-data checkout (${data})` : 'demo data (src/demo.ts)',
      };
    },
  };
}

export async function runCommand(argv: readonly string[], deps: Deps): Promise<number> {
  const { command, args } = parseArgs(argv);
  switch (command) {
    case 'grafana-generate':
      return grafana.generate(grafanaDeps(deps));
    case 'grafana-check':
      return grafana.check(grafanaDeps(deps));
    case 'grafana-load':
      return grafana.load(str(args, 'data'), grafanaDeps(deps));
    case 'grafana-parity':
      return grafana.parity(str(args, 'data'), grafanaDeps(deps));
    case 'grafana-mutations':
      return grafana.mutations(str(args, 'only'), grafanaDeps(deps));
    case 'record':
      return record('ci', args, deps);
    case 'record-chaos':
      return record('chaos', args, deps);
    case 'collect':
      return collectCommand(args, deps);
    case 'site':
      return siteCommand(args, deps);
    case 'alerts':
      return alertsCommand(args, deps);
    default:
      deps.out(
        'usage: matchday-metrics record|record-chaos|collect|site|alerts|grafana-generate|grafana-check|grafana-load|grafana-parity|grafana-mutations [options] (see metrics/README.md)',
      );
      return command === 'help' ? 0 : 2;
  }
}
