/**
 * npm run metrics:grafana:mutations (docs/adr/0017-grafana-as-code.md,
 * "Proof that it bites"): each mutation changes one operator, threshold or
 * min_samples in the GENERATED rules file, the way a hand edit of
 * provisioning/alerting/rules.yaml would, and must make both checks fail:
 *
 *   drift    grafana-check: the committed rules differ from what alerts.yaml generates
 *   parity   Grafana (provisioning reloaded) reports a state the TypeScript evaluator
 *            does not decide, in at least one parity fixture
 *
 * The file is restored and Grafana reloaded after each mutation, also when
 * a step throws. Needs the Compose project (docker-compose.metrics.yml).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AlertRule } from '../config';
import type { GrafanaApi } from './api';
import { parityWorlds } from './fixtures';
import { checkParity, worldInput } from './parity';
import { drift, RULES_FILE, ruleUid } from './provision';
import type { PgOptions } from './store';

export interface Mutation {
  id: string;
  alert: string;
  what: string;
  /** Text inside that alert's rule, replaced once. */
  find: string;
  replace: string;
}

export const MUTATIONS: readonly Mutation[] = [
  {
    id: 'a',
    alert: 'main-pass-rate',
    what: 'threshold 0.95 -> 0.9',
    find: 'expression: $A < 0.95',
    replace: 'expression: $A < 0.9',
  },
  {
    id: 'b',
    alert: 'main-pass-rate',
    what: 'operator < -> <=',
    find: 'expression: $A < 0.95',
    replace: 'expression: $A <= 0.95',
  },
  {
    id: 'c',
    alert: 'main-pass-rate',
    what: 'min_samples 10 -> 9',
    find: 'samples >= 10',
    replace: 'samples >= 9',
  },
  {
    id: 'd',
    alert: 'test-flake-rate',
    what: 'threshold 0.05 -> 0.1',
    find: 'expression: $A > 0.05',
    replace: 'expression: $A > 0.1',
  },
  {
    id: 'e',
    alert: 'job-p95-regression',
    what: 'operator > -> >=',
    find: 'expression: $A > 0.5',
    replace: 'expression: $A >= 0.5',
  },
  {
    id: 'f',
    alert: 'unlabelled-failures',
    what: 'threshold 7 -> 6',
    find: 'expression: $A > 7',
    replace: 'expression: $A > 6',
  },
  {
    id: 'g',
    alert: 'chaos-nightly',
    what: 'operator >= -> >',
    find: 'expression: $A >= 2',
    replace: 'expression: $A > 2',
  },
  {
    id: 'h',
    alert: 'quarantine-expired',
    what: 'operator > -> >=',
    find: 'expression: $A > 0',
    replace: 'expression: $A >= 0',
  },
];

/** Applies one mutation inside its alert's rule (from its uid to the next rule). */
export function applyMutation(rules: string, m: Mutation): string {
  const start = rules.indexOf(`uid: ${ruleUid(m.alert)}\n`);
  if (start < 0) throw new Error(`mutation ${m.id}: no rule ${m.alert} in ${RULES_FILE}`);
  const next = rules.indexOf('\n      - uid: ', start);
  const end = next < 0 ? rules.length : next;
  const block = rules.slice(start, end);
  const at = block.indexOf(m.find);
  if (at < 0 || block.indexOf(m.find, at + 1) >= 0)
    throw new Error(`mutation ${m.id}: "${m.find}" is not in rule ${m.alert} exactly once`);
  return `${rules.slice(0, start)}${block.slice(0, at)}${m.replace}${block.slice(at + m.find.length)}${rules.slice(end)}`;
}

export interface MutationRow {
  id: string;
  alert: string;
  what: string;
  drift: string;
  parity: string;
  caught: boolean;
}

export interface MutationContext {
  repoRoot: string;
  alerts: readonly AlertRule[];
  grafana: GrafanaApi;
  pg: PgOptions;
  out: (line: string) => void;
}

async function parityVerdict(ctx: MutationContext): Promise<string | null> {
  for (const w of parityWorlds()) {
    const result = await checkParity(w.name, worldInput(w, ctx.alerts), ctx.alerts, {
      grafana: ctx.grafana,
      pg: ctx.pg,
      source: `mutation fixture ${w.name}`,
    });
    const diff = result.alerts.find((a) => a.grafana !== a.evaluator);
    if (diff)
      return `fails: "${w.name}" fixture, ${diff.alert}: evaluator ${diff.evaluator}, Grafana ${diff.grafana}`;
  }
  return null;
}

export async function runMutations(
  selected: readonly Mutation[],
  ctx: MutationContext,
): Promise<{ rows: MutationRow[]; markdown: string; allCaught: boolean }> {
  const file = join(ctx.repoRoot, RULES_FILE);
  const read = (path: string): string | null => readFileSync(join(ctx.repoRoot, path), 'utf8');
  if (drift(ctx.alerts, read).length > 0)
    throw new Error(
      'the committed Grafana files already differ from alerts.yaml: run npm run metrics:grafana:check',
    );
  const original = readFileSync(file, 'utf8');
  const rows: MutationRow[] = [];
  for (const m of selected) {
    ctx.out(`mutation ${m.id}: ${m.alert}, ${m.what}`);
    let row: MutationRow;
    try {
      writeFileSync(file, applyMutation(original, m));
      const driftFound = drift(ctx.alerts, read);
      await ctx.grafana.reloadAlerting();
      const parity = await parityVerdict(ctx);
      row = {
        id: m.id,
        alert: m.alert,
        what: m.what,
        drift:
          driftFound.length > 0
            ? `fails: ${driftFound[0]!.file} line ${driftFound[0]!.line}`
            : 'passes',
        parity: parity ?? 'passes',
        caught: driftFound.length > 0 && parity !== null,
      };
    } catch (error) {
      row = {
        id: m.id,
        alert: m.alert,
        what: m.what,
        drift: 'not run',
        parity: `error: ${(error as Error).message}`,
        caught: false,
      };
    } finally {
      writeFileSync(file, original);
      await ctx.grafana.reloadAlerting();
    }
    ctx.out(`  drift ${row.drift}; parity ${row.parity}`);
    rows.push(row);
  }
  if (drift(ctx.alerts, read).length > 0)
    throw new Error(`${RULES_FILE} was not restored: run npm run metrics:grafana:generate`);
  const allCaught = rows.every((r) => r.caught);
  const markdown = [
    '### Grafana alert rules: mutation proof',
    '',
    'Each mutation edits the generated `metrics/grafana/provisioning/alerting/rules.yaml` and must fail both the drift check and the alert parity.',
    '',
    '| id | rule | mutation | drift check | alert parity | caught |',
    '|---|---|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.alert} | ${r.what} | ${r.drift} | ${r.parity} | ${r.caught ? 'yes' : '**NO**'} |`,
    ),
    '',
    allCaught
      ? `All ${rows.length} mutations caught by both checks.`
      : '**Not every mutation was caught by both checks.**',
    '',
  ].join('\n');
  return { rows, markdown, allCaught };
}
