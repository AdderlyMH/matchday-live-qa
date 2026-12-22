/**
 * Alert parity (docs/adr/0017-grafana-as-code.md): load a history into
 * PostgreSQL, wait until Grafana has evaluated every rule on it, and compare
 * the state Grafana reports with what the TypeScript evaluator (src/alerts.ts,
 * the one that syncs the quality-alert issues) decides for the same history.
 */
import type { AlertRule } from '../config';
import type { DashboardInput } from '../dashboard';
import { buildDashboard } from '../dashboard';
import type { RuleState } from './api';
import { statusOf } from './api';
import type { World } from './fixtures';
import type { GrafanaRows } from './rows';
import { grafanaRows } from './rows';
import type { PgOptions } from './store';
import { storeRows } from './store';
import { pollUntil } from './wait';

export interface GrafanaReader {
  serverTime(): Promise<Date>;
  ruleStates(): Promise<RuleState[]>;
}

export interface ParityDeps {
  grafana: GrafanaReader;
  pg: PgOptions;
  source: string;
  /** How long to wait for Grafana to evaluate every rule after the load (default 60 s: six evaluation intervals). */
  timeoutMs?: number;
  intervalMs?: number;
  store?: (options: PgOptions, rows: GrafanaRows) => Promise<void>;
}

export interface ParityResult {
  world: string;
  alerts: {
    alert: string;
    evaluator: string;
    grafana: string;
    /** Grafana's own words when they differ from the evaluator's. */
    raw: string | null;
  }[];
}

/** The dashboard input of a parity fixture: no classification rules, the world's labels. */
export function worldInput(w: World, alerts: readonly AlertRule[]): DashboardInput {
  return {
    history: w.history,
    rules: [],
    labels: w.labels,
    quarantine: w.quarantine,
    alerts,
    now: w.now,
    dataNote: `alert-parity fixture "${w.name}" (metrics/src/grafana/fixtures.ts)`,
  };
}

/**
 * Waits until every rule's last evaluation started after `loadedBy` (a
 * Grafana time taken once the load had committed: that evaluation read
 * the new rows).
 */
export async function statesAfter(
  grafana: GrafanaReader,
  names: readonly string[],
  loadedBy: Date,
  timeoutMs: number,
  intervalMs: number,
): Promise<Map<string, RuleState>> {
  // The Date header is rounded down to the second: one second later is surely after the commit.
  const after = loadedBy.getTime() + 1000;
  return pollUntil<Map<string, RuleState>>(
    async () => {
      const states = new Map((await grafana.ruleStates()).map((r) => [r.title, r]));
      const waiting = names.filter((n) => {
        const r = states.get(n);
        return !r?.lastEvaluation || Date.parse(r.lastEvaluation) < after;
      });
      return waiting.length === 0
        ? { value: states }
        : { last: `not yet evaluated on the new data: ${waiting.join(', ')}` };
    },
    {
      what: `Grafana evaluates every alert rule after the load at ${loadedBy.toISOString()}`,
      timeoutMs,
      intervalMs,
    },
  );
}

export async function checkParity(
  world: string,
  input: DashboardInput,
  alerts: readonly AlertRule[],
  deps: ParityDeps,
): Promise<ParityResult> {
  const dashboard = buildDashboard(input);
  await (deps.store ?? storeRows)(deps.pg, grafanaRows(dashboard, alerts, deps.source));
  const loadedBy = await deps.grafana.serverTime();
  const names = alerts.map((a) => a.name);
  const states = await statesAfter(
    deps.grafana,
    names,
    loadedBy,
    deps.timeoutMs ?? 60_000,
    deps.intervalMs ?? 500,
  );
  return {
    world,
    alerts: dashboard.alerts.map((a) => {
      // statesAfter returned: every rule is there.
      const rule = states.get(a.name)!;
      const grafana = statusOf(rule);
      return {
        alert: a.name,
        evaluator: a.status,
        grafana,
        raw:
          grafana !== a.status
            ? `state ${rule.state}, health ${rule.health}, instances [${rule.instances.join(', ')}]`
            : null,
      };
    }),
  };
}
