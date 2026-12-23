import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collect,
  fetchCiRecord,
  liveChaosRecord,
  liveCiRecord,
  recordArtifactName,
} from '../../src/collect';
import type { ApiRun } from '../../src/github';
import { hasRecord, loadHistory, writeRecord } from '../../src/history';
import type { ApiJob } from '../../src/record';
import { ci } from '../support/build';
import { FakeActions } from '../support/fake-actions';

const IOS =
  'iOS UI tests (XCUITest on the simulator against live-sim, vote-service and net-switch)';
const WEB = 'tv-web end to end (Puppeteer against the Compose stack)';

function run(id: number, attempts: number, partial: Partial<ApiRun> = {}): ApiRun {
  return {
    id,
    run_attempt: attempts,
    head_sha: `sha${id}`,
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-19T10:00:00Z',
    run_started_at: '2026-12-19T10:00:00Z',
    pull_requests: [],
    ...partial,
  };
}

function apiJob(id: number, name: string, attempt: number, conclusion = 'success'): ApiJob {
  return {
    id,
    name,
    status: 'completed',
    conclusion,
    started_at: '2026-12-19T10:00:00Z',
    completed_at: '2026-12-19T10:20:00Z',
    run_attempt: attempt,
    // A job that ran has steps; one without any never started.
    steps: [{ name: 'Set up job', status: 'completed', conclusion: 'success' }],
  };
}

const JUNIT_V1 =
  '<testsuite><testcase name="test_FLAG_001_x" time="20"><failure message="app-ready: not within 20 s"/></testcase></testsuite>';
const JUNIT_V3 = '<testsuite><testcase name="test_FLAG_001_x" time="20"/></testsuite>';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'metrics-collect-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the live record of this run attempt (the record-metrics job)', () => {
  test('meta and jobs from the API, messages of failed jobs, JUnit from the downloaded folders', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [
      run(10, 2, {
        event: 'pull_request',
        head_branch: 'feature',
        pull_requests: [{ number: 22 }],
      }),
    ];
    api.jobs.set('10/2', [
      apiJob(1, WEB, 1),
      {
        ...apiJob(2, IOS, 2, 'failure'),
        steps: [{ name: 'UI tests on the simulator', status: 'completed', conclusion: 'failure' }],
      },
      apiJob(3, 'Record metrics (this run attempt, never fails the run)', 2, ''),
    ]);
    api.notes.set(2, ['Process completed with exit code 65.']);
    api.logs.set(2, '2026-12-19T10:00:00.0000000Z app-ready: not within 20 s\nall good');
    const junitRoot = join(dir, 'junit');
    mkdirSync(join(junitRoot, 'ios'), { recursive: true });
    writeFileSync(join(junitRoot, 'ios', 'MatchdayLiveUITests.xml'), JUNIT_V1);
    const record = await liveCiRecord({
      api,
      runId: 10,
      attempt: 2,
      junitRoot,
      mutation: '',
      prFromEvent: null,
      now: new Date('2026-12-19T11:00:00Z'),
    });
    expect(record).toMatchObject({
      run_id: 10,
      attempt: 2,
      sha: 'sha10',
      branch: 'feature',
      pr: 22,
      event: 'pull_request',
      source: 'live',
      mutation: null,
      problems: [],
    });
    expect(record.jobs.map((j) => j.name)).toEqual([WEB, IOS]);
    expect(record.jobs[1]?.messages).toEqual(['app-ready: not within 20 s']);
    expect(record.junit).toEqual({ 'tv-web': 'carried', android: 'missing', ios: 'read' });
    expect(record.tests).toHaveLength(1);
  });

  test('an API failure is a problem in the record, never an exception', async () => {
    const api = new FakeActions();
    api.failOn = 'attempt';
    const record = await liveCiRecord({
      api,
      runId: 10,
      attempt: 1,
      junitRoot: join(dir, 'none'),
      mutation: 'f',
      prFromEvent: 5,
      now: new Date('2026-12-19T11:00:00Z'),
    });
    expect(record.problems[0]).toMatch(/^run meta: GitHub API/);
    expect(record).toMatchObject({ run_id: 10, attempt: 1, pr: 5, mutation: 'f', sha: 'unknown' });
  });

  test('the chaos record of this run: meta from the API, the summary file, the job status', async () => {
    const api = new FakeActions();
    api.runs['chaos.yml'] = [run(70, 1, { event: 'schedule' })];
    const summary = join(dir, 'summary.json');
    writeFileSync(
      summary,
      JSON.stringify([
        {
          id: 'CH-001',
          verdict: 'pass',
          passed: 1,
          iterations: [{ iteration: 1, passed: true, tests: [], numbers: { a: 1 } }],
        },
      ]),
    );
    const record = await liveChaosRecord({
      api,
      runId: 70,
      attempt: 1,
      summaryFile: summary,
      jobStatus: 'success',
      now: new Date('2026-12-19T05:00:00Z'),
    });
    expect(record).toMatchObject({
      kind: 'chaos',
      event: 'schedule',
      job_conclusion: 'success',
      experiments: [{ id: 'CH-001', verdict: 'pass' }],
    });
    const missing = await liveChaosRecord({
      api,
      runId: 70,
      attempt: 1,
      summaryFile: join(dir, 'nope.json'),
      jobStatus: 'failure',
      now: new Date(),
    });
    expect(missing.problems).toEqual(['no chaos summary to read']);
  });

  test('artifact names are unique per run and attempt', () => {
    expect(recordArtifactName('ci', 10, 2)).toBe('metrics-record-ci-10-2');
  });
});

describe('collect: records of recent runs into the history', () => {
  test('a live record artifact is taken as it is; an attempt without one is backfilled from the API', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(10, 2)];
    const live = ci({ run_id: 10, attempt: 1, created_at: '2026-12-19T10:00:00Z' });
    api.artifacts.set(10, [
      {
        id: 501,
        name: 'metrics-record-ci-10-1',
        expired: false,
        files: { 'record.json': JSON.stringify(live) },
      },
    ]);
    api.jobs.set('10/2', [apiJob(1, IOS, 2)]);
    const report = await collect(api, dir, { days: 3, now: new Date('2026-12-20T00:00:00Z') });
    expect(report).toMatchObject({
      live: 1,
      backfilled: 1,
      skipped: 0,
      partial: false,
      problems: [],
    });
    expect(hasRecord(dir, 'ci', 10, 1)).toEqual({ exists: true, source: 'live' });
    expect(hasRecord(dir, 'ci', 10, 2)).toEqual({ exists: true, source: 'backfill' });
  });

  test('a run already recorded live is not fetched again', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(10, 1)];
    writeRecord(dir, ci({ run_id: 10, attempt: 1 }));
    const report = await collect(api, dir, { days: 3, now: new Date('2026-12-20T00:00:00Z') });
    expect(report).toMatchObject({ live: 0, backfilled: 0, skipped: 1 });
    expect(api.requests).toBe(2); // the two run lists only
  });

  test('backfill (the FLAG-001 incident): attempts 1 and 2 failed, 3 passed; the one JUnit artifact left belongs to attempt 3', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(42, 3)];
    api.jobs.set('42/1', [apiJob(1, IOS, 1, 'failure')]);
    api.jobs.set('42/2', [apiJob(2, IOS, 2, 'failure')]);
    api.jobs.set('42/3', [apiJob(3, IOS, 3, 'success')]);
    api.notes.set(1, ['Process completed with exit code 65.']);
    api.artifacts.set(42, [
      {
        id: 900,
        name: 'junit-ios',
        expired: false,
        files: { 'MatchdayLiveUITests.xml': JUNIT_V3 },
      },
      { id: 901, name: 'junit-android', expired: true, files: {} },
    ]);
    const report = await collect(api, dir, { days: 90, now: new Date('2026-12-20T00:00:00Z') });
    expect(report.backfilled).toBe(3);
    const records = loadHistory(dir).ci.sort((a, b) => a.attempt - b.attempt);
    expect(
      records.map((r) => [r.attempt, r.junit.ios, r.tests.length, r.jobs[0]?.conclusion]),
    ).toEqual([
      [1, 'expired', 0, 'failure'],
      [2, 'expired', 0, 'failure'],
      [3, 'read', 1, 'success'],
    ]);
    expect(records[0]?.jobs[0]?.messages).toEqual(['Process completed with exit code 65.']);
  });

  test('backfill of chaos runs reads summary.json from the chaos-reports artifact while it lasts', async () => {
    const api = new FakeActions();
    api.runs['chaos.yml'] = [run(70, 1, { event: 'schedule', conclusion: 'failure' })];
    api.jobs.set('70/1', [
      apiJob(7, 'Chaos experiments (Toxiproxy against the Compose stack)', 1, 'failure'),
    ]);
    api.artifacts.set(70, [
      {
        id: 700,
        name: 'chaos-reports-70-1',
        expired: false,
        files: {
          'summary.json': JSON.stringify([
            {
              id: 'CH-003',
              verdict: 'fail',
              passed: 0,
              iterations: [
                {
                  iteration: 1,
                  passed: false,
                  tests: [{ title: 'CH-003: x', status: 'failed', message: 'p95 too high' }],
                  numbers: { attempt_ms: { p95: 2400 } },
                },
              ],
            },
          ]),
        },
      },
    ]);
    await collect(api, dir, { days: 90, now: new Date('2026-12-20T00:00:00Z') });
    expect(loadHistory(dir).chaos[0]).toMatchObject({
      source: 'backfill',
      job_conclusion: 'failure',
      ch003_p95_ms: 2400,
    });
  });

  test('the request budget ends a backfill early: what was written stays, the report says to run again', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(1, 1), run(2, 1, { created_at: '2026-12-18T10:00:00Z' })];
    api.jobs.set('1/1', [apiJob(1, IOS, 1)]);
    api.failOn = 'artifacts 2';
    const report = await collect(api, dir, { days: 90, now: new Date('2026-12-20T00:00:00Z') });
    expect(report.partial).toBe(true);
    expect(report.backfilled).toBe(1);
    expect(report.problems[0]).toMatch(/budget/);
  });

  test('a record artifact that names another run (a forged one, from a fork) is refused and the attempt backfilled', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(10, 1)];
    const forged = ci({ run_id: 99, attempt: 1, created_at: '2026-12-19T10:00:00Z' });
    api.artifacts.set(10, [
      {
        id: 501,
        name: 'metrics-record-ci-10-1',
        expired: false,
        files: { 'record.json': JSON.stringify(forged) },
      },
    ]);
    api.jobs.set('10/1', [apiJob(1, IOS, 1)]);
    const report = await collect(api, dir, { days: 3, now: new Date('2026-12-20T00:00:00Z') });
    expect(report).toMatchObject({ live: 0, backfilled: 1 });
    expect(report.problems).toEqual([
      'metrics-record-ci-10-1: the record is for run 99 attempt 1, not run 10 attempt 1',
    ]);
    expect(hasRecord(dir, 'ci', 99, 1).exists).toBe(false);
  });

  test('an unreadable record artifact is a problem, and the attempt is backfilled instead', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(10, 1)];
    api.artifacts.set(10, [
      {
        id: 501,
        name: 'metrics-record-ci-10-1',
        expired: false,
        files: { 'record.json': '{"kind":"ci"}' },
      },
    ]);
    api.jobs.set('10/1', [apiJob(1, IOS, 1)]);
    const report = await collect(api, dir, { days: 3, now: new Date('2026-12-20T00:00:00Z') });
    expect(report).toMatchObject({ live: 0, backfilled: 1 });
    expect(report.problems[0]).toMatch(/^metrics-record-ci-10-1: /);
    expect(readFileSync(join(dir, 'records', 'ci', '2026-12-19', '10-1.json'), 'utf8')).toContain(
      '"source":"backfill"',
    );
  });
});

// Phase 9A: the triage agent reads one run attempt, with or without a history.
describe('the record of one run attempt (fetchCiRecord)', () => {
  const now = new Date('2026-12-22T12:00:00Z');

  test('its record artifact when there is one, and only that attempt is read', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(30, 2)];
    api.artifacts.set(30, [
      {
        id: 7,
        name: recordArtifactName('ci', 30, 1),
        expired: false,
        files: { 'record.json': JSON.stringify(ci({ run_id: 30, attempt: 1, source: 'live' })) },
      },
    ]);
    const record = await fetchCiRecord(api, 30, 1, now);
    expect(record).toMatchObject({ run_id: 30, attempt: 1, source: 'live' });
  });

  test('no artifact: rebuilt from the API; without an attempt, the latest one', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(31, 2)];
    api.jobs.set('31/2', [apiJob(5, IOS, 2, 'failure')]);
    api.notes.set(5, ['The job was not acquired by Runner of type hosted']);
    const record = await fetchCiRecord(api, 31, null, now);
    expect(record).toMatchObject({ run_id: 31, attempt: 2, source: 'backfill' });
    expect(record.jobs[0]?.messages).toEqual(['The job was not acquired by Runner of type hosted']);
  });

  test('an attempt that does not exist, or has not finished, is refused', async () => {
    const api = new FakeActions();
    api.runs['ci.yml'] = [run(32, 1, { status: 'in_progress' })];
    await expect(fetchCiRecord(api, 32, 3, now)).rejects.toThrow('has 1 attempt(s), not 3');
    await expect(fetchCiRecord(api, 32, null, now)).rejects.toThrow('not completed (in_progress)');
  });
});
