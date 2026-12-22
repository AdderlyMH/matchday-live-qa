/**
 * The Grafana commands of the metrics CLI (src/commands.ts):
 *
 *   grafana-generate    write the provisioned alert rules and dashboard (from alerts.yaml)
 *   grafana-check       exit 1 when the committed files differ from what alerts.yaml generates
 *   grafana-load        [--data <dir>]  load the metrics into PostgreSQL (demo data without --data)
 *   grafana-parity      [--data <dir>]  load, wait for Grafana to evaluate, compare its alert
 *                       states with the TypeScript evaluator's (the parity fixtures without --data)
 *   grafana-mutations   the mutation proof: each mutated rule must fail the check and the parity
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AlertRule } from '../config';
import { loadAlerts } from '../config';
import type { DashboardInput } from '../dashboard';
import { buildDashboard } from '../dashboard';
import { GrafanaApi, grafanaOptions } from './api';
import { parityWorlds } from './fixtures';
import { MUTATIONS, runMutations } from './mutations';
import type { ParityResult } from './parity';
import { checkParity, worldInput } from './parity';
import { drift, generatedFiles } from './provision';
import { grafanaRows } from './rows';
import { pgOptions, storeRows } from './store';

export interface GrafanaDeps {
  env: Record<string, string | undefined>;
  now: Date;
  out: (line: string) => void;
  repoRoot: string;
  /** The dashboard input of `--data <dir>`, or of the demo data without it (src/commands.ts). */
  input: (data: string | null) => { input: DashboardInput; source: string };
}

const alertsOf = (deps: GrafanaDeps): AlertRule[] =>
  loadAlerts(join(deps.repoRoot, 'metrics', 'alerts.yaml'));

const readRepo =
  (deps: GrafanaDeps) =>
  (path: string): string | null => {
    const file = join(deps.repoRoot, path);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };

export function generate(deps: GrafanaDeps): number {
  for (const [path, text] of Object.entries(generatedFiles(alertsOf(deps)))) {
    const file = join(deps.repoRoot, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    deps.out(`wrote ${path}`);
  }
  return 0;
}

export function check(deps: GrafanaDeps): number {
  const found = drift(alertsOf(deps), readRepo(deps));
  if (found.length === 0) {
    deps.out(
      'grafana-check: the provisioned alert rules and dashboard are what alerts.yaml generates',
    );
    return 0;
  }
  for (const d of found) {
    deps.out(
      d.line === null
        ? `DRIFT ${d.file}: missing`
        : `DRIFT ${d.file}, line ${d.line}:\n  committed: ${d.actual ?? '(end of file)'}\n  generated: ${d.expected ?? '(end of file)'}`,
    );
  }
  deps.out(
    'The committed Grafana files differ from what metrics/alerts.yaml generates. Change alerts.yaml (never the generated files), then run npm run metrics:grafana:generate.',
  );
  return 1;
}

export async function load(data: string | null, deps: GrafanaDeps): Promise<number> {
  const { input, source } = deps.input(data);
  const dashboard = buildDashboard(input);
  const rows = grafanaRows(dashboard, input.alerts, source);
  await storeRows(pgOptions(deps.env), rows);
  deps.out(
    `loaded ${source}: ${rows.alert_metric.length} alert metrics, ${rows.daily_metric.length} daily values, ${rows.failure.length} failures, ${rows.flake.length} flaky, ${rows.job_duration.length} jobs`,
  );
  for (const a of rows.alert_metric)
    deps.out(
      `  ${a.evaluator_status.padEnd(12)} ${a.alert}: ${a.value ?? 'n/a'} (${a.samples} samples)`,
    );
  return 0;
}

function report(results: ParityResult[], deps: GrafanaDeps): boolean {
  let same = true;
  for (const r of results) {
    deps.out(`${r.world}:`);
    for (const a of r.alerts) {
      const ok = a.grafana === a.evaluator;
      same &&= ok;
      deps.out(
        `  ${ok ? 'same' : 'DIFF'}  ${a.alert.padEnd(22)} evaluator ${a.evaluator.padEnd(12)} grafana ${a.grafana}${a.raw ? ` (${a.raw})` : ''}`,
      );
    }
  }
  return same;
}

export async function parity(data: string | null, deps: GrafanaDeps): Promise<number> {
  const grafana = new GrafanaApi(grafanaOptions(deps.env));
  const pg = pgOptions(deps.env);
  const alerts = alertsOf(deps);
  const worlds = data
    ? [{ name: 'data', ...deps.input(data) }]
    : parityWorlds().map((w) => ({ name: w.name, input: worldInput(w, alerts), source: w.name }));
  const results: ParityResult[] = [];
  for (const w of worlds)
    results.push(await checkParity(w.name, w.input, alerts, { grafana, pg, source: w.source }));
  const same = report(results, deps);
  deps.out(
    same
      ? 'grafana-parity: Grafana reports the state the TypeScript evaluator decides, for every alert'
      : 'grafana-parity: Grafana and the TypeScript evaluator DISAGREE (above)',
  );
  return same ? 0 : 1;
}

export async function mutations(only: string | null, deps: GrafanaDeps): Promise<number> {
  const selected = only ? MUTATIONS.filter((m) => only.split(',').includes(m.id)) : MUTATIONS;
  const outcome = await runMutations(selected, {
    repoRoot: deps.repoRoot,
    alerts: alertsOf(deps),
    grafana: new GrafanaApi(grafanaOptions(deps.env)),
    pg: pgOptions(deps.env),
    out: deps.out,
  });
  const dir = join(deps.repoRoot, 'reports', 'grafana');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'mutations.json'), `${JSON.stringify(outcome.rows, null, 2)}\n`);
  writeFileSync(join(dir, 'mutations.md'), outcome.markdown);
  deps.out(outcome.markdown);
  deps.out(`wrote reports/grafana/mutations.md and .json`);
  const summary = deps.env.GITHUB_STEP_SUMMARY;
  if (summary) writeFileSync(summary, `${outcome.markdown}\n`, { flag: 'a' });
  return outcome.allCaught ? 0 : 1;
}
