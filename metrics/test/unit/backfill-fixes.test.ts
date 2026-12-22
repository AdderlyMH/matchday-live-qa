/**
 * Phase 8B fixes, each found in the first backfill (test/fixtures/backfill,
 * real records): (a) backfilled pull-request records have pr = null, so
 * `pr:` labels never match; (b) `test:` label filters miss job failures
 * whose message names the test; (c) plan-check and parity failing on a
 * missing junit-* / parity-* artifact of a job that failed or was cancelled
 * are knock-on failures, not failures of their own.
 */
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, flakeStats, observe, recordFailures, runOutcomes } from '../../src/analyse';
import { humanLabel } from '../../src/classify';
import { collect } from '../../src/collect';
import { loadAlerts, loadLabels, loadQuarantine, loadRules, parseLabels } from '../../src/config';
import { buildDashboard } from '../../src/dashboard';
import { loadHistory } from '../../src/history';
import { rollupDay } from '../../src/rollup';
import { renderSite } from '../../src/site/render';
import type { CiRecord } from '../../src/types';
import { ci, job, JOB } from '../support/build';
import { FakeActions } from '../support/fake-actions';

const root = join(__dirname, '..', '..');
const fixtureDir = join(root, 'test', 'fixtures', 'backfill');
const files = {
  rules: loadRules(join(root, 'classification.yaml')),
  labels: loadLabels(join(root, 'labels.yaml')),
  alerts: loadAlerts(join(root, 'alerts.yaml')),
  quarantine: loadQuarantine(join(root, '..', 'test-plan', 'quarantine.yaml')),
};
const now = new Date('2026-12-22T08:00:00Z');
const history = () => loadHistory(fixtureDir);
const record = (runId: number, attempt: number): CiRecord =>
  history().ci.find((r) => r.run_id === runId && r.attempt === attempt)!;
const items = (records: readonly CiRecord[], labels = files.labels) =>
  failures(records, runOutcomes(observe(records)), files.rules, labels, now);

const SHA_PR14_A = '9e8036658d1fd0d42fe3e6d698c26d479fe90b49';
const SHA_PR14_B = '8bc1d4607b';
const SHA_PR20 = '2574dd07116e021df04224f2f5c3bcd17dddebd3';

function pullsApi(): FakeActions {
  const api = new FakeActions();
  const pr14b = history().ci.find((r) => r.run_id === 49934533687)!.sha;
  expect(pr14b.startsWith(SHA_PR14_B)).toBe(true);
  api.pulls.set(SHA_PR14_A, [{ number: 14, head: { ref: 'phase-4c-ios-e2e', sha: SHA_PR14_A } }]);
  api.pulls.set(pr14b, [{ number: 14, head: { ref: 'phase-4c-ios-e2e', sha: pr14b } }]);
  api.pulls.set(SHA_PR20, [
    // The API lists every pull request the commit is in; only #20 has it as its head.
    { number: 19, head: { ref: 'phase-7a-overlay-migration', sha: 'another-sha' } },
    { number: 20, head: { ref: 'phase-7b-mobile-overlay-parity', sha: SHA_PR20 } },
  ]);
  return api;
}

describe('(a) the pull request of a backfilled record', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'metrics-prs-'));
    cpSync(fixtureDir, dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('the shape of the first backfill: pull-request records without a pr', () => {
    const prRecords = history().ci.filter((r) => r.event === 'pull_request');
    expect(prRecords.filter((r) => r.pr === null).map((r) => `${r.run_id}-${r.attempt}`)).toEqual([
      '49916360560-1',
      '49916360560-2',
      '49934533687-1',
      '49934533687-2',
      '50394157274-1',
    ]);
  });

  test('records already stored get their pr from the API, once per commit; pushes are left alone', async () => {
    const api = pullsApi();
    const report = await collect(api, dir, { days: 3, now });
    expect(report).toMatchObject({ prs_resolved: 5, partial: false, problems: [] });
    expect(api.pullCalls.sort()).toEqual([SHA_PR14_A, record(49934533687, 1).sha, SHA_PR20].sort());
    const after = loadHistory(dir).ci;
    expect(
      after
        .map((r) => `${r.run_id}-${r.attempt} ${r.event} ${r.pr} ${r.source}`)
        .sort()
        .join('\n'),
    ).toBe(
      [
        '49916360560-1 pull_request 14 backfill',
        '49916360560-2 pull_request 14 backfill',
        '49934533687-1 pull_request 14 backfill',
        '49934533687-2 pull_request 14 backfill',
        '50178712469-1 push null backfill',
        '50209846259-1 push null backfill',
        '50394157274-1 pull_request 20 backfill',
        '50736549859-1 push null backfill',
        '50946462269-1 pull_request 26 live',
        '50968665331-1 push null live',
      ].join('\n'),
    );
    // Nothing else in a record changes.
    const before = record(50394157274, 1);
    expect(after.find((r) => r.run_id === 50394157274)).toEqual({ ...before, pr: 20 });
  });

  test('a second collection asks nothing more', async () => {
    await collect(pullsApi(), dir, { days: 3, now });
    const again = pullsApi();
    expect(await collect(again, dir, { days: 3, now })).toMatchObject({ prs_resolved: 0 });
    expect(again.pullCalls).toEqual([]);
  });

  test('a commit no pull request matches keeps pr null, and says so', async () => {
    const api = pullsApi();
    api.pulls.set(SHA_PR20, [
      { number: 19, head: { ref: 'phase-7a-overlay-migration', sha: 'x' } },
    ]);
    const report = await collect(api, dir, { days: 3, now });
    expect(loadHistory(dir).ci.find((r) => r.run_id === 50394157274)?.pr).toBeNull();
    expect(report.problems).toEqual([
      `run 50394157274: no pull request matches ${SHA_PR20} (phase-7b-mobile-overlay-parity); not asked again`,
    ]);
  });

  // Phase 9A: what GitHub really answers for this repository's own history (2026-12-22).
  test('a run of an EARLIER push: the pull request has a later head, and the same head branch', async () => {
    const api = pullsApi();
    const later = '87cdd21500000000000000000000000000000000';
    api.pulls.set(SHA_PR14_A, [{ number: 14, head: { ref: 'phase-4c-ios-e2e', sha: later } }]);
    const report = await collect(api, dir, { days: 3, now });
    expect(report).toMatchObject({ prs_resolved: 5, problems: [] });
    expect(
      loadHistory(dir)
        .ci.filter((r) => r.run_id === 49916360560)
        .map((r) => r.pr),
    ).toEqual([14, 14]);
  });

  test('the head commit wins over the head branch; two pull requests of one branch stay ambiguous', async () => {
    const api = pullsApi();
    const branch = 'phase-7b-mobile-overlay-parity';
    api.pulls.set(SHA_PR20, [
      { number: 21, head: { ref: branch, sha: 'later' } },
      { number: 20, head: { ref: branch, sha: SHA_PR20 } },
    ]);
    await collect(api, dir, { days: 3, now });
    expect(loadHistory(dir).ci.find((r) => r.run_id === 50394157274)?.pr).toBe(20);

    rmSync(dir, { recursive: true, force: true });
    cpSync(fixtureDir, dir, { recursive: true });
    api.pulls.set(SHA_PR20, [
      { number: 21, head: { ref: branch, sha: 'later' } },
      { number: 20, head: { ref: branch, sha: 'later-too' } },
    ]);
    const report = await collect(api, dir, { days: 3, now });
    expect(loadHistory(dir).ci.find((r) => r.run_id === 50394157274)?.pr).toBeNull();
    expect(report.problems).toEqual([
      `run 50394157274: pull requests 21, 20 all match ${SHA_PR20} (${branch}); pr left empty`,
    ]);
  });

  test.each([
    ['GitHub lists none (a force-pushed branch)', []],
    [
      'GitHub lists only another branch',
      [{ number: 22, head: { ref: 'fix/vote003-within-one-frame', sha: 'x' } }],
    ],
  ])('%s: reported once, stored, and never asked again', async (_what, pulls) => {
    const api = pullsApi();
    api.pulls.set(SHA_PR20, pulls);
    const first = await collect(api, dir, { days: 3, now });
    expect(first.problems).toHaveLength(1);
    expect(loadHistory(dir).ci.find((r) => r.run_id === 50394157274)).toMatchObject({
      pr: null,
      pr_lookup: 'none',
    });
    api.pullCalls = [];
    const second = await collect(api, dir, { days: 3, now });
    expect(second).toMatchObject({ prs_resolved: 0, problems: [] });
    expect(api.pullCalls).toEqual([]);
  });

  test('a lookup that failed is not an answer: the commit is asked again', async () => {
    const api = pullsApi();
    api.failOn = 'pulls';
    await collect(api, dir, { days: 3, now });
    api.failOn = null;
    expect(await collect(api, dir, { days: 3, now })).toMatchObject({ prs_resolved: 5 });
  });

  test('a new backfill of a pull-request run whose API answer lists no pull request gets its pr', async () => {
    const api = pullsApi();
    const sha = 'f00d000000000000000000000000000000000001';
    api.runs['ci.yml'] = [
      {
        id: 900000501,
        run_attempt: 1,
        head_sha: sha,
        head_branch: 'phase-8b-grafana',
        event: 'pull_request',
        status: 'completed',
        conclusion: 'success',
        created_at: '2026-12-22T07:00:00Z',
        pull_requests: [],
      },
    ];
    api.jobs.set('900000501/1', []);
    api.pulls.set(sha, [{ number: 29, head: { ref: 'phase-8b-grafana', sha } }]);
    await collect(api, dir, { days: 3, now });
    expect(loadHistory(dir).ci.find((r) => r.run_id === 900000501)?.pr).toBe(29);
  });

  test('when the request budget runs out, the records not reached stay as they were', async () => {
    const api = pullsApi();
    api.failOn = 'pulls';
    const report = await collect(api, dir, { days: 3, now });
    expect(report.partial).toBe(true);
    expect(
      loadHistory(dir).ci.filter((r) => r.event === 'pull_request' && r.pr === null),
    ).toHaveLength(5);
  });

  test('then `pr: 14` in labels.yaml labels the first iOS UI test run of PR #14', async () => {
    // FOCUS-001 and the audit findings: only the pr: 14 entries can label them.
    const onlyPr14 = (f: { test: string | null }) =>
      /^test_FOCUS_001_|AccessibilityIssues$/.test(f.test ?? '');
    const before = items([record(49934533687, 2)]).filter(onlyPr14);
    expect(before).toHaveLength(6);
    expect(before.filter((f) => f.human !== null)).toEqual([]);
    await collect(pullsApi(), dir, { days: 3, now });
    const after = items(
      loadHistory(dir).ci.filter((r) => r.run_id === 49934533687 && r.attempt === 2),
    );
    expect(
      after
        .filter((f) => f.kind === 'test' && /^test_(FLAG|FOCUS)_001_/.test(f.test ?? ''))
        .map((f) => [f.test, f.human?.label, f.human?.ref]),
    ).toEqual([
      [
        'test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting',
        'environment',
        'docs/adr/0012-ios-ui-tests.md (decision 10), PR #14',
      ],
      [
        'test_FOCUS_001_focusFollowsThePollAndIsNeverLost',
        'test',
        'docs/adr/0012-ios-ui-tests.md (decision 10), PR #14',
      ],
    ]);
    // The five audits of that run found real issues: the pr: 14 product label.
    expect(
      after.filter((f) => /AccessibilityIssues$/.test(f.test ?? '')).map((f) => f.human?.label),
    ).toEqual(['product', 'product', 'product', 'product', 'product']);
  });
});

describe('(b) a test name at the start of a job failure line', () => {
  test('a backfilled iOS job failure (no JUnit) names its tests', () => {
    const [failure] = items([record(50178712469, 1)]);
    expect(failure).toMatchObject({ kind: 'job', test: null });
    expect(failure?.tests_in_message).toEqual(['test_reconnectingHasNoAccessibilityIssues']);
  });

  test('labels.yaml: the audit-timeout label (test: AccessibilityIssues$) now labels it', () => {
    const [failure] = items([record(50178712469, 1)]);
    expect(failure?.human).toMatchObject({
      label: 'environment',
      test: 'AccessibilityIssues$',
      message: 'Audit failed to complete in time|Code=-56',
    });
  });

  test('labels.yaml: the FLAG-001 window label (test: ^test_FLAG_001_) labels the "app ready" failure', () => {
    const [ios] = items([record(50736549859, 1)]).filter((f) => f.job === JOB.ios);
    expect(ios?.tests_in_message).toEqual([
      'test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting__overlay_v2',
    ]);
    expect(ios?.human).toMatchObject({ test: '^test_FLAG_001_', label: 'environment' });
  });

  const labels = (entry: string) =>
    parseLabels(
      `labels:\n  - ${entry}\n    label: environment\n    who: someone\n    note: n\n    ref: r\n`,
    );

  test('a test filter matches a named test, and nothing else', () => {
    const [failure] = items([record(50209846259, 1)]);
    expect(
      humanLabel(failure!, labels(`run_id: 50209846259\n    test: '^test_FLAG_001_'`)),
    ).not.toBeNull();
    expect(
      humanLabel(failure!, labels(`run_id: 50209846259\n    test: '^test_FOCUS_001_'`)),
    ).toBeNull();
  });

  test('test and message must match the same line: one test cannot borrow another one’s message', () => {
    const r = ci({
      run_id: 77,
      jobs: [
        job(JOB.ios, {
          conclusion: 'failure',
          messages: [
            'test_FLAG_001_pollsKillSwitch, failed - app ready (app-root): not within 20 s.',
            '##[error] test_adBreakHasNoAccessibilityIssues, failed: caught error: Code=-56 "Audit failed to complete in time"',
          ],
        }),
      ],
    });
    const [failure] = items([r]);
    expect(failure?.tests_in_message).toEqual([
      'test_FLAG_001_pollsKillSwitch',
      'test_adBreakHasNoAccessibilityIssues',
    ]);
    expect(
      humanLabel(
        failure!,
        labels(`run_id: 77\n    test: '^test_FLAG_001_'\n    message: 'not within 20 s'`),
      ),
    ).not.toBeNull();
    expect(
      humanLabel(
        failure!,
        labels(`run_id: 77\n    test: 'AccessibilityIssues$'\n    message: 'Code=-56'`),
      ),
    ).not.toBeNull();
    expect(
      humanLabel(
        failure!,
        labels(`run_id: 77\n    test: '^test_FLAG_001_'\n    message: 'Code=-56'`),
      ),
    ).toBeNull();
  });

  test('a line that does not start with a test name names nothing', () => {
    const r = ci({
      jobs: [
        job(JOB.node, {
          conclusion: 'failure',
          messages: [
            'Executed 2 tests, with 0 failures (0 unexpected) in 36.428 (36.429) seconds',
            'Error, something broke',
            'Unsafe member access .state on a type that cannot be resolved',
          ],
        }),
      ],
    });
    expect(items([r])[0]?.tests_in_message).toEqual([]);
  });
});

describe('(c) knock-on failures: a missing junit-* or parity-* artifact of a job that did not succeed', () => {
  const knockOn = (records: CiRecord[]) =>
    items(records)
      .filter((f) => f.knock_on !== null)
      .map(
        (f) =>
          `${f.run_id}-${f.attempt} ${f.job.split(' (')[0]} <- ${f.knock_on!.map((k) => `${k.artifact}: ${k.conclusion}`).join(', ')}`,
      );

  test('every plan-check and parity failure of the backfill fixture is a knock-on of the iOS UI tests', () => {
    expect(knockOn(history().ci)).toEqual([
      '49916360560-1 Plan check <- junit-ios: cancelled',
      '49916360560-2 Plan check <- junit-ios: failure',
      '49934533687-1 Plan check <- junit-ios: cancelled',
      '50394157274-1 Migration parity <- parity-ios: cancelled',
      '50394157274-1 Plan check <- junit-ios: cancelled',
      '50946462269-1 Migration parity <- parity-ios: cancelled',
      '50946462269-1 Plan check <- junit-ios: cancelled',
      '50968665331-1 Migration parity <- parity-ios: cancelled',
      '50968665331-1 Plan check <- junit-ios: cancelled',
    ]);
  });

  test('a knock-on is never debt, also without a label (main, 50968665331)', () => {
    const noLabels = items([record(50968665331, 1)], []);
    expect(noLabels.map((f) => [f.job.split(' (')[0], f.label, f.debt])).toEqual([
      ['Migration parity', null, false],
      ['Plan check', null, false],
    ]);
  });

  test('when the job that writes the artifact succeeded, the missing artifact is a failure of its own', () => {
    const r = record(50968665331, 1);
    const iosPassed: CiRecord = {
      ...r,
      jobs: r.jobs.map((j) => (j.name === JOB.ios ? { ...j, conclusion: 'success' } : j)),
    };
    const own = items([iosPassed], []);
    expect(own.map((f) => [f.job.split(' (')[0], f.knock_on, f.debt])).toEqual([
      ['Migration parity', null, true],
      ['Plan check', null, true],
    ]);
  });

  test('the parity artifact of tv-web is parity-traces', () => {
    const r = ci({
      jobs: [
        job(JOB.web, { conclusion: 'failure', failed_step: 'Start the stack' }),
        job(JOB.parity, {
          conclusion: 'failure',
          messages: ['Unable to download artifact(s): Artifact not found for name: parity-traces'],
        }),
      ],
    });
    expect(items([r]).find((f) => f.job === JOB.parity)?.knock_on).toEqual([
      { artifact: 'parity-traces', job: JOB.web, conclusion: 'failure' },
    ]);
  });

  test('the dashboard: not counted as failures or debt, counted and shown as knock-on', () => {
    const d = buildDashboard({ history: history(), ...files, now, dataNote: null });
    expect(d.knockOn).toBe(9);
    const total = Object.values(d.failureCounts).reduce((a, b) => a + b, 0);
    expect(total).toBe(d.failures.filter((f) => f.knock_on === null && f.age_days < 30).length);
    expect(d.failures.filter((f) => f.knock_on !== null && f.debt)).toEqual([]);
    const html = renderSite(d, { repoUrl: null });
    expect(html).toContain('knock-on of iOS UI tests: cancelled');
    expect(html).toMatch(
      /knock-on \(not a failure of its own\)<\/span><\/td><td class="num">9<\/td>/,
    );
  });

  test('the rollup of a day: knock-ons apart from the failures by label', () => {
    const day = rollupDay('2026-12-22', history().ci, [], files.rules, files.labels, now);
    expect(day.knock_on).toBe(4);
    expect(Object.values(day.failures).reduce((a, b) => a + b, 0)).toBe(
      items(history().ci).filter(
        (f) => f.created_at.startsWith('2026-12-22') && f.knock_on === null,
      ).length,
    );
  });

  test('the hand-written knock-on label of labels.yaml is no longer needed: it matched knock-ons only', () => {
    const old = parseLabels(
      [
        'labels:',
        '  - from: 2026-12-16',
        '    to: 2026-12-22',
        "    message: 'Artifact not found for name: (junit|parity)-ios'",
        '    label: infra',
        '    who: AdderlyMH',
        '    note: Knock-on failure.',
        '    ref: first backfill',
      ].join('\n'),
    );
    const matched = items(history().ci, old).filter((f) => f.human !== null);
    expect(matched.length).toBe(9);
    expect(matched.filter((f) => f.knock_on === null)).toEqual([]);
    expect(
      loadLabels(join(root, 'labels.yaml')).filter((l) =>
        /Artifact not found/.test(l.message ?? ''),
      ),
    ).toEqual([]);
  });
});

describe('(c) knock-ons in the flake numbers', () => {
  // 50968665331: attempt 1 had the iOS UI tests cancelled and plan-check and parity
  // failing as knock-ons; a re-run of all jobs (attempt 2) passed.
  const rerun = (r: CiRecord, iosConclusion = 'success'): CiRecord => ({
    ...r,
    attempt: 2,
    jobs: r.jobs.map((j) => ({
      ...j,
      ran_in_attempt: 2,
      conclusion: j.name === JOB.ios ? iosConclusion : 'success',
      messages: [],
    })),
  });
  const flakes = (records: CiRecord[]) => flakeStats(runOutcomes(observe(records)), 30);
  const of = (records: CiRecord[], name: string) => flakes(records).find((s) => s.name === name);

  test('a knock-on failure is not a flaky run of plan-check or parity, nor of the overall rate', () => {
    const first = record(50968665331, 1);
    const records = [first, rerun(first)];
    expect(of(records, JOB.planCheck)).toMatchObject({ runs: 1, flaky: 0, rate: 0 });
    expect(of(records, JOB.parity)).toMatchObject({ runs: 1, flaky: 0, rate: 0 });
    expect(flakes(records).filter((s) => s.flaky > 0)).toEqual([]);
    const d = buildDashboard({
      history: { ci: records, chaos: [], rollups: [], problems: [] },
      ...files,
      now,
      dataNote: null,
    });
    expect(d.flakes).toEqual([]);
    expect(d.summary.flake.flaky).toBe(0);
    expect(d.trend.find((t) => t.date === '2026-12-22')?.flaky).toBe(0);
  });

  test('a missing artifact whose job succeeded is still a flake of plan-check', () => {
    const first = record(50968665331, 1);
    const iosPassed: CiRecord = {
      ...first,
      jobs: first.jobs.map((j) => (j.name === JOB.ios ? { ...j, conclusion: 'success' } : j)),
    };
    expect(of([iosPassed, rerun(iosPassed)], JOB.planCheck)).toMatchObject({
      runs: 1,
      flaky: 1,
    });
  });
});

describe('recordFailures: the facts of one attempt, before any label (phase 9A)', () => {
  test('a manual (mutation) run is never measured, and its failures can still be read', () => {
    const measured = record(49934533687, 2);
    const manual = { ...measured, event: 'workflow_dispatch' };
    expect(items([manual])).toEqual([]);
    expect(recordFailures(manual).map((f) => f.facts.test)).toEqual(
      items([measured]).map((f) => f.test),
    );
  });

  test('knock-ons are marked with the job they follow', () => {
    expect(recordFailures(record(50394157274, 1)).every((f) => f.knock_on !== null)).toBe(true);
  });
});
