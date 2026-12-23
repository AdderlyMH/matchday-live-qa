/**
 * Replay: the incidents this project diagnosed, fed through the real paths
 * (fake API -> collect -> history -> dashboard; JUnit -> record ->
 * dashboard), asserting what the flake and classification output must say.
 * Fixtures: test/fixtures/replay/README.md.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect } from '../../src/collect';
import { loadAlerts, loadLabels, loadQuarantine, loadRules } from '../../src/config';
import { buildDashboard } from '../../src/dashboard';
import type { ApiRun } from '../../src/github';
import { loadHistory } from '../../src/history';
import type { ApiJob } from '../../src/record';
import { buildCiRecord } from '../../src/record';
import type { CiRecord } from '../../src/types';
import { FakeActions } from '../support/fake-actions';

const root = join(__dirname, '..', '..');
const fixture = (name: string): string =>
  readFileSync(join(root, 'test', 'fixtures', 'replay', name), 'utf8');
const files = {
  rules: loadRules(join(root, 'classification.yaml')),
  labels: loadLabels(join(root, 'labels.yaml')),
  alerts: loadAlerts(join(root, 'alerts.yaml')),
  quarantine: loadQuarantine(join(root, '..', 'test-plan', 'quarantine.yaml')),
};
const IOS =
  'iOS UI tests (XCUITest on the simulator against live-sim, vote-service and net-switch)';
const FLAG = 'test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting';
const AUDIT = 'test_preMatchHasNoAccessibilityIssues';
const now = new Date('2026-12-21T12:00:00Z');

interface Incident {
  run: ApiRun;
  jobs: Record<string, ApiJob[]>;
  annotations: Record<string, string[]>;
  logs: Record<string, string>;
  artifacts: { id: number; name: string; expired: boolean; files: Record<string, string> }[];
}

describe('replay: FLAG-001 failed in attempts 1 and 2, passed in attempt 3 (backfilled from the API)', () => {
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'metrics-replay-'));
    const incident = JSON.parse(fixture('flag-001-backfill.json')) as Incident;
    const api = new FakeActions();
    api.runs['ci.yml'] = [incident.run];
    for (const [attempt, jobs] of Object.entries(incident.jobs))
      api.jobs.set(`${incident.run.id}/${attempt}`, jobs);
    for (const [id, notes] of Object.entries(incident.annotations))
      api.notes.set(Number(id), notes);
    for (const [id, log] of Object.entries(incident.logs)) api.logs.set(Number(id), log);
    api.artifacts.set(incident.run.id, incident.artifacts);
    const report = await collect(api, dir, { days: 90, now });
    expect(report).toMatchObject({ backfilled: 3, live: 0, partial: false, problems: [] });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('what a backfilled record has and lacks: JUnit only for attempt 3, the log line for 1 and 2', () => {
    const records = loadHistory(dir).ci.sort((a, b) => a.attempt - b.attempt);
    expect(records.map((r) => [r.attempt, r.source, r.junit.ios, r.tests.length, r.pr])).toEqual([
      [1, 'backfill', 'expired', 0, 20],
      [2, 'backfill', 'expired', 0, 20],
      [3, 'backfill', 'read', 6, 20],
    ]);
    expect(records[0]?.jobs[0]?.messages).toEqual([
      'MatchdayUITestCase.swift:223: error: -[MatchdayLiveUITests.FlagAndFocusTests test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting] : failed - app ready (app-root, no banner, a match period): not within 20 s.',
      '** TEST EXECUTE FAILED **',
    ]);
  });

  test('flake: the iOS job is flaky in that run (failed, failed, passed); the test itself cannot be seen without JUnit', () => {
    const d = buildDashboard({ history: loadHistory(dir), ...files, now, dataNote: null });
    expect(d.flakes.map((f) => [f.key, f.flaky, f.runs, f.rate])).toEqual([
      [`job|${IOS}`, 1, 1, 1],
    ]);
    expect(d.flakes[0]?.groups[0]).toMatchObject({
      count: 2,
      signature: expect.stringContaining(
        'app ready (app-root, no banner, a match period): not within N s',
      ),
    });
  });

  test('classification: two failures, both suspected environment by the log rule, flaky, not debt', () => {
    const d = buildDashboard({ history: loadHistory(dir), ...files, now, dataNote: null });
    expect(
      d.failures.map((f) => [f.attempt, f.kind, f.suspected?.rule, f.label, f.flaky, f.debt]),
    ).toEqual([
      [2, 'job', 'first-test-not-ready-in-log', 'environment', true, false],
      [1, 'job', 'first-test-not-ready-in-log', 'environment', true, false],
    ]);
    expect(d.summary.debt).toBe(0);
  });
});

describe('replay: the same incidents as live records (JUnit kept by the record step)', () => {
  const meta = (attempt: number, created: string) => ({
    run_id: 900000077,
    attempt,
    sha: '0000000000000000000000000000000000a0d170',
    branch: 'main',
    pr: null,
    event: 'push',
    created_at: created,
    attempt_started_at: created,
    mutation: null,
  });
  const record = (
    attempt: number,
    xml: string,
    conclusion: string,
    created = '2026-12-19T10:20:00Z',
  ): CiRecord =>
    buildCiRecord({
      meta: meta(attempt, created),
      jobs: [
        {
          id: attempt,
          name: IOS,
          status: 'completed',
          conclusion,
          started_at: created,
          completed_at: created,
          run_attempt: attempt,
          // A job that ran has steps; one without any never started.
          steps: [{ name: 'Set up job', status: 'completed', conclusion: 'success' }],
        },
      ],
      messages: new Map(),
      junit: { ios: [{ name: 'MatchdayLiveUITests.xml', xml }] },
      source: 'live',
      now,
      problems: [],
    });

  test('FLAG-001: a flaky test, suspected first-test-not-ready, human label environment (labels.yaml window)', () => {
    const history = {
      ci: [
        record(1, fixture('junit-flag-001-failed.xml'), 'failure'),
        record(2, fixture('junit-flag-001-failed.xml'), 'failure'),
        record(3, fixture('junit-flag-001-passed.xml'), 'success'),
      ],
      chaos: [],
      rollups: [],
      problems: [],
    };
    const d = buildDashboard({ history, ...files, now, dataNote: null });
    const test = d.flakes.find((f) => f.name === FLAG);
    expect(test).toMatchObject({ scenario: 'FLAG-001', platform: 'ios', flaky: 1, runs: 1 });
    const flagFailures = d.failures.filter((f) => f.test === FLAG);
    expect(flagFailures).toHaveLength(2);
    for (const f of flagFailures) {
      expect(f).toMatchObject({ index: 1, flaky: true, debt: false, label: 'environment' });
      expect(f.suspected?.rule).toBe('first-test-not-ready');
      expect(f.human?.ref).toContain('docs/adr/0012');
    }
    expect(d.quarantine.flakyNotQuarantined.map((f) => f.name)).toEqual([FLAG]);
    expect(d.passRates.find((p) => p.scenario === 'FLAG-001')).toMatchObject({
      runs: 1,
      passed: 0,
      history: [false],
    });
  });

  test('the audit timeout: suspected environment (ios-audit-timeout), and a re-run that passes makes it flaky', () => {
    const history = {
      ci: [
        record(1, fixture('junit-audit-timeout.xml'), 'failure', '2026-12-20T09:00:00Z'),
        record(2, fixture('junit-flag-001-passed.xml'), 'success', '2026-12-20T09:00:00Z'),
      ],
      chaos: [],
      rollups: [],
      problems: [],
    };
    const d = buildDashboard({ history, ...files, now, dataNote: null });
    expect(d.failures).toHaveLength(1);
    expect(d.failures[0]).toMatchObject({
      test: AUDIT,
      scenario: null,
      flaky: true,
      label: 'environment',
      suspected: { rule: 'ios-audit-timeout', label: 'environment' },
    });
    expect(d.failures[0]?.human?.label).toBe('environment');
    expect(d.flakes.find((f) => f.name === AUDIT)?.groups[0]?.signature).toContain(
      'Audit failed to complete in time',
    );
  });

  test('outside the labels.yaml window the same audit timeout is still suspected, never product, and not debt only because it is flaky-and-suspected', () => {
    const history = {
      ci: [record(1, fixture('junit-audit-timeout.xml'), 'failure', '2027-02-01T09:00:00Z')],
      chaos: [],
      rollups: [],
      problems: [],
    };
    const d = buildDashboard({
      history,
      ...files,
      now: new Date('2027-02-02T00:00:00Z'),
      dataNote: null,
    });
    expect(d.failures[0]).toMatchObject({ human: null, label: 'environment', debt: false });
  });
});
