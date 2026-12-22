/**
 * Grafana as code without Grafana (phase 8B): the generated provisioning, the
 * drift check, the parity fixtures, the rows, the SQL statements, the API
 * client and the parity logic against fakes. The same checks against a real
 * Grafana are in test/grafana (npm run metrics:grafana:test).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadAlerts, loadLabels, loadQuarantine, loadRules, parseAlerts } from '../../src/config';
import { buildDashboard } from '../../src/dashboard';
import { demoHistory } from '../../src/demo';
import type { RuleState } from '../../src/grafana/api';
import { GrafanaApi, grafanaOptions, statusOf } from '../../src/grafana/api';
import * as commands from '../../src/grafana/commands';
import { INTENDED, parityWorlds } from '../../src/grafana/fixtures';
import { applyMutation, MUTATIONS } from '../../src/grafana/mutations';
import type { GrafanaReader } from '../../src/grafana/parity';
import { checkParity, statesAfter, worldInput } from '../../src/grafana/parity';
import {
  alertRulesFile,
  DASHBOARD_FILE,
  drift,
  generatedFiles,
  RULES_FILE,
} from '../../src/grafana/provision';
import { grafanaRows } from '../../src/grafana/rows';
import { loadStatements, pgOptions } from '../../src/grafana/store';
import { ConditionTimeoutError, pollUntil } from '../../src/grafana/wait';
import { ratio } from '../../src/stats';

const repoRoot = join(__dirname, '..', '..', '..');
const alerts = loadAlerts(join(repoRoot, 'metrics', 'alerts.yaml'));
const readRepo = (p: string): string | null => readFileSync(join(repoRoot, p), 'utf8');

interface RuleDoc {
  groups: {
    interval: string;
    rules: {
      uid: string;
      title: string;
      condition: string;
      noDataState: string;
      execErrState: string;
      for: string;
      data: { refId: string; model: { rawSql?: string; expression?: string; type?: string } }[];
    }[];
  }[];
}

describe('the provisioned alert rules', () => {
  test('the committed files are what alerts.yaml generates (the drift check)', () => {
    expect(drift(alerts, readRepo)).toEqual([]);
  });

  test('one rule per alert: its query keeps only a value with min_samples samples, its condition is <op> threshold', () => {
    const doc = parse(alertRulesFile(alerts)) as RuleDoc;
    const rules = doc.groups[0]!.rules;
    expect(doc.groups[0]!.interval).toBe('10s');
    expect(rules.map((r) => r.title)).toEqual(alerts.map((a) => a.name));
    for (const [i, a] of alerts.entries()) {
      const r = rules[i]!;
      expect(r).toMatchObject({
        uid: `matchday-${a.name}`,
        condition: 'C',
        noDataState: 'NoData',
        execErrState: 'Error',
        for: '0s',
      });
      expect(r.data[0]!.model.rawSql).toBe(
        `SELECT value FROM alert_metric WHERE alert = '${a.name}' AND value IS NOT NULL AND samples >= ${a.min_samples}`,
      );
      expect(r.data[1]!.model).toMatchObject({
        type: 'math',
        expression: `$A ${a.op} ${a.threshold}`,
      });
    }
  });

  test('a changed alerts.yaml changes the rules: the drift check names the file and the line', () => {
    const changed = alerts.map((a) => (a.name === 'main-pass-rate' ? { ...a, threshold: 0.9 } : a));
    const found = drift(changed, readRepo);
    expect(found).toEqual([
      {
        file: RULES_FILE,
        line: expect.any(Number),
        expected: '              expression: $A < 0.9',
        actual: '              expression: $A < 0.95',
      },
    ]);
  });

  test('a missing file is drift; CRLF line endings are not', () => {
    expect(drift(alerts, (p) => (p === DASHBOARD_FILE ? null : readRepo(p)))).toEqual([
      { file: DASHBOARD_FILE, line: null, expected: null, actual: null },
    ]);
    expect(drift(alerts, (p) => readRepo(p)!.replace(/\n/g, '\r\n'))).toEqual([]);
  });

  test('a file cut short: the first missing line is reported', () => {
    const cut = (p: string) => readRepo(p)!.split('\n').slice(0, 5).join('\n');
    // Lines 1 to 5 are there; line 6 is the first that differs.
    expect(drift(alerts, cut)[0]).toMatchObject({ file: RULES_FILE, line: 6, actual: null });
  });

  test('every mutation of the proof applies once, inside its own rule', () => {
    const rules = alertRulesFile(alerts);
    for (const m of MUTATIONS) {
      const mutated = applyMutation(rules, m);
      const changed = mutated.split('\n').filter((line, i) => line !== rules.split('\n')[i]);
      expect(changed).toHaveLength(1);
      expect(changed[0]).toContain(m.replace);
    }
    expect(() => applyMutation(rules, { ...MUTATIONS[0]!, alert: 'no-such-alert' })).toThrow(
      'no rule no-such-alert',
    );
    expect(() => applyMutation(rules, { ...MUTATIONS[0]!, find: '$A > 0.05' })).toThrow(
      'not in rule main-pass-rate exactly once',
    );
  });
});

describe('the parity fixtures', () => {
  test.each(parityWorlds().map((w) => [w.name, w] as const))(
    'fixture "%s": the evaluator puts every alert where the fixture means it to be',
    (name, world) => {
      const d = buildDashboard(worldInput(world, alerts));
      expect(Object.fromEntries(d.alerts.map((a) => [a.name, a.status]))).toEqual(INTENDED[name]);
    },
  );

  test('the "ok" fixture sits on each threshold it can', () => {
    const ok = parityWorlds().find((w) => w.name === 'ok')!;
    const d = buildDashboard(worldInput(ok, alerts));
    expect(Object.fromEntries(d.alerts.map((a) => [a.name, a.value]))).toEqual({
      'main-pass-rate': 0.95,
      'test-flake-rate': 0.05,
      'job-p95-regression': 0.5,
      'unlabelled-failures': 7,
      'chaos-nightly': 1,
      'quarantine-expired': 0,
    });
  });
});

describe('the rows Grafana reads', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  const input = {
    history: demoHistory(now),
    rules: loadRules(join(repoRoot, 'metrics', 'classification.yaml')),
    labels: loadLabels(join(repoRoot, 'metrics', 'labels.yaml')),
    quarantine: loadQuarantine(join(repoRoot, 'test-plan', 'quarantine.yaml')),
    alerts,
    now,
    dataNote: 'DEMO',
  };
  const d = buildDashboard(input);
  const rows = grafanaRows(d, alerts, 'demo');

  test('alert metrics: the value and samples the TypeScript evaluator computed, and its status', () => {
    expect(rows.alert_metric.map((r) => [r.alert, r.value, r.samples, r.evaluator_status])).toEqual(
      d.alerts.map((a) => [a.name, a.value, a.samples, a.status]),
    );
    expect(rows.alert_metric.map((r) => r.min_samples)).toEqual(alerts.map((a) => a.min_samples));
  });

  test('daily values: the rollups as stored, the two rates by stats.ratio', () => {
    for (const r of d.trend) {
      const of = (series: string) =>
        rows.daily_metric.find((x) => x.day === r.date && x.series === series)?.value ?? null;
      expect(of('main_pass_rate')).toBe(ratio(r.main_green_first_attempt, r.main_runs));
      expect(of('flake_ratio')).toBe(ratio(r.flaky, r.results));
      expect(of('failures_unlabelled')).toBe(r.failures.unlabelled);
      expect(of('knock_on')).toBe(r.knock_on ?? null);
    }
    expect(rows.load_info).toEqual([
      expect.objectContaining({ source: 'demo', note: 'DEMO', ci_records: d.data.ci_records }),
    ]);
  });

  test('a knock-on failure says which artifact and job it follows; a job failure names its tests', () => {
    const r = grafanaRows(
      {
        ...d,
        failures: [
          {
            ...d.failures[0]!,
            kind: 'job',
            job: 'Plan check (x)',
            tests_in_message: ['test_A_b'],
            knock_on: [{ artifact: 'junit-ios', job: 'iOS UI tests (x)', conclusion: 'cancelled' }],
          },
        ],
      },
      alerts,
      'x',
    );
    expect(r.failure[0]).toMatchObject({
      test_or_job: 'job: Plan check (x) (tests: test_A_b)',
      knock_on: 'junit-ios missing: iOS UI tests (x) cancelled',
    });
  });
});

describe('the PostgreSQL statements', () => {
  test('one transaction: drop, create, then batched inserts with one parameter per value', () => {
    const base = grafanaRows(
      buildDashboard(worldInput(parityWorlds()[0]!, alerts)),
      alerts,
      'fixture',
    );
    const many = {
      ...base,
      daily_metric: Array.from({ length: 1001 }, (_, i) => ({
        day: '2026-12-01',
        series: `s${i}`,
        value: i,
      })),
    };
    const s = loadStatements(many);
    expect(s[0]!.text).toBe(
      'DROP TABLE IF EXISTS load_info, alert_metric, daily_metric, failure, flake, job_duration',
    );
    expect(s.slice(1, 7).map((x) => x.text.split(' (')[0])).toEqual([
      'CREATE TABLE load_info',
      'CREATE TABLE alert_metric',
      'CREATE TABLE daily_metric',
      'CREATE TABLE failure',
      'CREATE TABLE flake',
      'CREATE TABLE job_duration',
    ]);
    const daily = s.filter((x) => x.text.startsWith('INSERT INTO daily_metric'));
    expect(daily.map((x) => x.values.length)).toEqual([1500, 1500, 3]);
    expect(daily[2]!.text).toBe(
      'INSERT INTO daily_metric (day, series, value) VALUES ($1, $2, $3)',
    );
    const alertInsert = s.find((x) => x.text.startsWith('INSERT INTO alert_metric'))!;
    expect(alertInsert.values.length).toBe(alerts.length * 9);
  });

  test('a null value stays null (no value: not enough data)', () => {
    const rows = grafanaRows(
      buildDashboard(worldInput(parityWorlds()[2]!, alerts)),
      alerts,
      'fixture',
    );
    const insert = loadStatements(rows).find((x) => x.text.startsWith('INSERT INTO alert_metric'))!;
    // job-p95-regression (the third rule) has no value with 9 recent samples; value is column 4 of 9.
    expect(alerts[2]?.name).toBe('job-p95-regression');
    expect(insert.values.slice(2 * 9, 2 * 9 + 5)).toEqual([
      'job-p95-regression',
      'job_p95_growth',
      'medium',
      null,
      0,
    ]);
  });

  test('connection: the password is required; host, port, user and database default to the Compose project', () => {
    expect(() => pgOptions({})).toThrow('METRICS_PG_PASSWORD is not set');
    expect(pgOptions({ METRICS_PG_PASSWORD: 'p' })).toEqual({
      host: '127.0.0.1',
      port: 5433,
      user: 'metrics',
      password: 'p',
      database: 'matchday_metrics',
    });
  });
});

const rule = (partial: Partial<RuleState>): RuleState => ({
  title: 'main-pass-rate',
  state: 'inactive',
  health: 'ok',
  lastEvaluation: '2026-12-20T12:00:10Z',
  instances: ['Normal'],
  lastError: null,
  ...partial,
});

describe('the Grafana API client', () => {
  test('what Grafana reports, in the evaluator’s words', () => {
    expect(statusOf(rule({ instances: ['Alerting'], state: 'firing' }))).toBe('firing');
    expect(statusOf(rule({ instances: ['Normal'] }))).toBe('ok');
    expect(statusOf(rule({ instances: [] }))).toBe('ok');
    expect(statusOf(rule({ instances: ['NoData'], health: 'nodata' }))).toBe('insufficient');
    expect(statusOf(rule({ instances: ['Pending'] }))).toBe('pending');
    expect(statusOf(rule({ instances: ['Error'], health: 'error', lastError: 'db' }))).toBe(
      'error: db',
    );
    expect(statusOf(rule({ health: 'error' }))).toBe('error: no message');
  });

  test('admin password required; the URL defaults to the Compose project', () => {
    expect(() => grafanaOptions({})).toThrow('GRAFANA_ADMIN_PASSWORD is not set');
    expect(grafanaOptions({ GRAFANA_ADMIN_PASSWORD: 'x' })).toEqual({
      url: 'http://127.0.0.1:3300',
      user: 'admin',
      password: 'x',
    });
  });

  function fake(routes: Record<string, () => Response>) {
    const calls: { url: string; init?: RequestInit }[] = [];
    return {
      calls,
      api: new GrafanaApi({
        url: 'http://grafana',
        user: 'admin',
        password: 'pw',
        fetch: (url, init) => {
          calls.push({ url, init });
          const key = `${init?.method ?? 'GET'} ${url.replace('http://grafana', '')}`;
          return Promise.resolve(routes[key]?.() ?? new Response('nope', { status: 404 }));
        },
      }),
    };
  }

  test('rule states, the server clock, reload, a panel query; basic auth on every call', async () => {
    const { api, calls } = fake({
      'GET /api/prometheus/grafana/api/v1/rules': () =>
        Response.json({
          data: {
            groups: [
              {
                name: 'quality-alerts',
                rules: [
                  {
                    name: 'main-pass-rate',
                    state: 'firing',
                    health: 'ok',
                    lastEvaluation: '2026-12-20T12:00:10Z',
                    alerts: [{ state: 'Alerting' }],
                  },
                  { name: 'chaos-nightly', lastEvaluation: '0001-01-01T00:00:00Z', lastError: '' },
                ],
              },
            ],
          },
        }),
      'GET /api/health': () =>
        new Response('{}', { headers: { date: 'Sun, 20 Dec 2026 12:00:05 GMT' } }),
      'POST /api/admin/provisioning/alerting/reload': () => new Response('{}'),
      'POST /api/ds/query': () =>
        Response.json({ results: { A: { frames: [{ data: { values: [[1, 2, 3]] } }] } } }),
      'GET /api/dashboards/uid/matchday-quality': () =>
        Response.json({ dashboard: { panels: [{ id: 1, title: 'Loaded data' }] } }),
    });
    expect(await api.ruleStates()).toEqual([
      rule({ state: 'firing', instances: ['Alerting'] }),
      {
        title: 'chaos-nightly',
        state: 'unknown',
        health: 'unknown',
        lastEvaluation: null,
        instances: [],
        lastError: null,
      },
    ]);
    expect((await api.serverTime()).toISOString()).toBe('2026-12-20T12:00:05.000Z');
    await api.reloadAlerting();
    expect(await api.query({ refId: 'A' }, '0', '1')).toEqual({ error: null, rows: 3 });
    expect((await api.dashboard('matchday-quality')).panels).toHaveLength(1);
    const auth = `Basic ${Buffer.from('admin:pw').toString('base64')}`;
    expect(
      calls.every((c) => (c.init?.headers as Record<string, string>).authorization === auth),
    ).toBe(true);
  });

  test('errors: a failed call, a missing Date header, a query error', async () => {
    const { api } = fake({
      'GET /api/health': () => new Response('{}'),
      'POST /api/ds/query': () =>
        Response.json({ results: { A: { error: 'relation does not exist' } } }, { status: 400 }),
    });
    await expect(api.ruleStates()).rejects.toThrow(
      'Grafana 404 on GET /api/prometheus/grafana/api/v1/rules: nope',
    );
    await expect(api.serverTime()).rejects.toThrow('no Date header');
    expect(await api.query({}, '0', '1')).toEqual({ error: 'relation does not exist', rows: 0 });
  });
});

describe('waiting on a condition with a deadline', () => {
  test('returns the value once the check has one; reports the last state on timeout', async () => {
    let t = 0;
    const clock = () => t;
    const pause = (ms: number) => ((t += ms), Promise.resolve());
    let n = 0;
    expect(
      await pollUntil(() => Promise.resolve(++n < 3 ? { last: `try ${n}` } : { value: n }), {
        what: 'x',
        timeoutMs: 1000,
        intervalMs: 100,
        clock,
        pause,
      }),
    ).toBe(3);
    await expect(
      pollUntil(() => Promise.reject(new Error('down')), {
        what: 'Grafana answers',
        timeoutMs: 300,
        intervalMs: 100,
        clock,
        pause,
      }),
    ).rejects.toThrow(new ConditionTimeoutError('Grafana answers', 300, 'down'));
  });
});

describe('the parity logic (fake Grafana and store)', () => {
  const world = parityWorlds().find((w) => w.name === 'firing')!;
  const stored: unknown[] = [];

  function fakeGrafana(answers: RuleState[][]): GrafanaReader {
    return {
      serverTime: () => Promise.resolve(new Date('2026-12-20T12:00:05Z')),
      ruleStates: () => Promise.resolve(answers.length > 1 ? answers.shift()! : answers[0]!),
    };
  }
  const all = (partial: Partial<RuleState>) =>
    alerts.map((a) => rule({ title: a.name, ...partial }));

  test('waits for an evaluation that started after the load, then compares', async () => {
    const grafana = fakeGrafana([
      all({ lastEvaluation: '2026-12-20T12:00:05Z', instances: ['Normal'] }),
      all({ lastEvaluation: '2026-12-20T12:00:06Z', instances: ['Alerting'] }),
    ]);
    const result = await checkParity('firing', worldInput(world, alerts), alerts, {
      grafana,
      pg: pgOptions({ METRICS_PG_PASSWORD: 'p' }),
      source: 'unit',
      intervalMs: 0,
      store: (_o, rows) => (stored.push(rows), Promise.resolve()),
    });
    expect(stored).toHaveLength(1);
    expect(result.alerts.every((a) => a.grafana === 'firing' && a.evaluator === 'firing')).toBe(
      true,
    );
  });

  test('a rule Grafana does not run: the wait gives up at its deadline and names it', async () => {
    const states = all({ lastEvaluation: '2026-12-20T12:00:20Z', instances: ['Normal'] }).filter(
      (r) => r.title !== 'chaos-nightly',
    );
    const reader: GrafanaReader = {
      serverTime: () => Promise.resolve(new Date('2026-12-20T12:00:05Z')),
      ruleStates: () => Promise.resolve(states),
    };
    const result = await statesAfter(
      reader,
      ['main-pass-rate'],
      new Date('2026-12-20T12:00:05Z'),
      100,
      0,
    );
    expect(result.get('main-pass-rate')?.instances).toEqual(['Normal']);
    await expect(
      checkParity('firing', worldInput(world, alerts), alerts, {
        grafana: reader,
        pg: pgOptions({ METRICS_PG_PASSWORD: 'p' }),
        source: 'unit',
        intervalMs: 0,
        timeoutMs: 50,
        store: () => Promise.resolve(),
      }),
    ).rejects.toThrow('not yet evaluated on the new data: chaos-nightly');
  });

  test('a disagreement is reported with Grafana’s state, health and instances', async () => {
    const result = await checkParity('firing', worldInput(world, alerts), alerts, {
      grafana: fakeGrafana([
        all({ lastEvaluation: '2026-12-20T12:00:30Z', instances: ['Normal'] }),
      ]),
      pg: pgOptions({ METRICS_PG_PASSWORD: 'p' }),
      source: 'unit',
      intervalMs: 0,
      store: () => Promise.resolve(),
    });
    expect(result.alerts[0]).toEqual({
      alert: 'main-pass-rate',
      evaluator: 'firing',
      grafana: 'ok',
      raw: 'state inactive, health ok, instances [Normal]',
    });
  });
});

describe('grafana-generate and grafana-check', () => {
  let root: string;
  const lines: string[] = [];
  const deps = () => ({
    env: {},
    now: new Date('2026-12-21T12:00:00Z'),
    out: (l: string) => lines.push(l),
    repoRoot: root,
    input: () => {
      throw new Error('not used');
    },
  });
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metrics-grafana-'));
    mkdirSync(join(root, 'metrics'), { recursive: true });
    writeFileSync(
      join(root, 'metrics', 'alerts.yaml'),
      readFileSync(join(repoRoot, 'metrics', 'alerts.yaml')),
    );
    lines.length = 0;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('check fails before generate, passes after it, fails again when alerts.yaml changes', () => {
    expect(commands.check(deps())).toBe(1);
    expect(lines).toContain(`DRIFT ${RULES_FILE}: missing`);
    expect(commands.generate(deps())).toBe(0);
    expect(
      Object.keys(generatedFiles(alerts)).map((f) => readFileSync(join(root, f), 'utf8')),
    ).toEqual(Object.values(generatedFiles(alerts)));
    expect(commands.check(deps())).toBe(0);
    const text = readFileSync(join(root, 'metrics', 'alerts.yaml'), 'utf8').replace(
      'threshold: 0.95',
      'threshold: 0.9',
    );
    expect(parseAlerts(text)[0]?.threshold).toBe(0.9);
    writeFileSync(join(root, 'metrics', 'alerts.yaml'), text);
    lines.length = 0;
    expect(commands.check(deps())).toBe(1);
    expect(lines[0]).toMatch(
      /^DRIFT metrics\/grafana\/provisioning\/alerting\/rules\.yaml, line \d+:/,
    );
  });
});
