import type { CiRecord } from '../../src/types';
import type { HumanLabel, QuarantineEntry, Rule } from '../../src/config';
import {
  chaosView,
  durations,
  failures,
  flakeStats,
  mainPassRate,
  mutationRuns,
  normaliseMessage,
  observe,
  parityHealth,
  passRates,
  quarantineView,
  runOutcomes,
  timeToGreen,
} from '../../src/analyse';
import { at, chaos, ci, job, JOB, test as tc } from '../support/build';

const WEB_FLAKY = 'VOTE-003: poll opens exactly as the ad break ends [a]';

describe('flaky: failed and passed on the same sha', () => {
  test('"re-run failed jobs": failed in attempt 1, passed in attempt 2 of the same run', () => {
    const records = [
      ci({
        run_id: 1,
        attempt: 1,
        tests: [
          tc('tv-web', WEB_FLAKY, {
            result: 'failed',
            message: 'poll not within one frame (37 ms)',
          }),
        ],
      }),
      ci({ run_id: 1, attempt: 2, tests: [tc('tv-web', WEB_FLAKY)] }),
    ];
    const outcomes = runOutcomes(observe(records));
    const test = outcomes.find((o) => o.key === `tv-web|${WEB_FLAKY}`);
    expect(test).toMatchObject({
      outcome: 'flaky',
      flaky_by: 'attempts',
      attempts: [
        { attempt: 1, result: 'failed' },
        { attempt: 2, result: 'passed' },
      ],
    });
    const webJob = outcomes.find((o) => o.key === `job|${JOB.web}`);
    expect(webJob).toMatchObject({ outcome: 'flaky', flaky_by: 'attempts' });
  });

  test('a job carried over by "re-run failed jobs" is one result, not two', () => {
    const records = [
      ci({ run_id: 1, attempt: 1, jobs: [job(JOB.node), job(JOB.ios, { conclusion: 'failure' })] }),
      ci({
        run_id: 1,
        attempt: 2,
        jobs: [job(JOB.node, { ran_in_attempt: 1 }), job(JOB.ios, { ran_in_attempt: 2 })],
      }),
    ];
    const outcomes = runOutcomes(observe(records));
    expect(outcomes.find((o) => o.key === `job|${JOB.node}`)?.attempts).toHaveLength(1);
    expect(outcomes.find((o) => o.key === `job|${JOB.ios}`)).toMatchObject({ outcome: 'flaky' });
  });

  test('a re-run of the whole workflow: every job runs again and counts again', () => {
    const records = [
      ci({ run_id: 1, attempt: 1, jobs: [job(JOB.node), job(JOB.ios, { conclusion: 'failure' })] }),
      ci({
        run_id: 1,
        attempt: 2,
        jobs: [job(JOB.node, { ran_in_attempt: 2 }), job(JOB.ios, { ran_in_attempt: 2 })],
      }),
    ];
    const outcomes = runOutcomes(observe(records));
    expect(outcomes.find((o) => o.key === `job|${JOB.node}`)).toMatchObject({
      outcome: 'pass',
      attempts: [{}, {}],
    });
  });

  test('two runs on the same sha (a new run, not an attempt): the failing run is flaky by sha, the passing one passes', () => {
    const records = [
      ci({
        run_id: 1,
        sha: 's',
        created_at: at(1),
        tests: [tc('ios', 'test_FLAG_001_x', { result: 'failed' })],
      }),
      ci({ run_id: 2, sha: 's', created_at: at(2), tests: [tc('ios', 'test_FLAG_001_x')] }),
      ci({
        run_id: 3,
        sha: 'other',
        created_at: at(3),
        tests: [tc('ios', 'test_FLAG_001_x', { result: 'failed' })],
      }),
    ];
    const byRun = Object.fromEntries(
      runOutcomes(observe(records))
        .filter((o) => o.kind === 'test')
        .map((o) => [o.run_id, [o.outcome, o.flaky_by]]),
    );
    expect(byRun).toEqual({ 1: ['flaky', 'sha'], 2: ['pass', null], 3: ['fail', null] });
  });

  test('cancelled and skipped jobs, skipped tests and mutation runs are not results', () => {
    const records = [
      ci({
        jobs: [job(JOB.node, { conclusion: 'cancelled' }), job(JOB.ios, { conclusion: 'skipped' })],
        tests: [tc('ios', 'test_SYNC_003_x', { result: 'skipped' })],
      }),
      ci({
        run_id: 2,
        event: 'workflow_dispatch',
        mutation: 'a',
        tests: [tc('ios', 'test_VOTE_005_x', { result: 'failed' })],
      }),
    ];
    expect(observe(records)).toEqual([]);
  });

  test('flake rate per key over the last N runs it ran in, with the failure messages grouped', () => {
    const records = [];
    for (let run = 1; run <= 12; run++) {
      const flaky = run === 3 || run === 9;
      records.push(
        ci({
          run_id: run,
          sha: `s${run}`,
          created_at: at(run),
          tests: [
            tc(
              'tv-web',
              WEB_FLAKY,
              flaky ? { result: 'failed', message: `poll not within one frame (${run}7 ms)` } : {},
            ),
          ],
        }),
      );
      if (flaky)
        records.push(
          ci({
            run_id: run,
            attempt: 2,
            sha: `s${run}`,
            created_at: at(run),
            tests: [tc('tv-web', WEB_FLAKY)],
          }),
        );
    }
    const stats = flakeStats(runOutcomes(observe(records)), 10);
    const web = stats.find((s) => s.key === `tv-web|${WEB_FLAKY}`);
    // The last 10 runs are 3..12: run 3 and run 9 flaked.
    expect(web).toMatchObject({
      runs: 10,
      flaky: 2,
      failed: 0,
      rate: 0.2,
      scenario: 'VOTE-003',
      platform: 'tv-web',
    });
    expect(web?.groups).toEqual([
      {
        signature: 'poll not within one frame (N ms)',
        count: 2,
        example: 'poll not within one frame (97 ms)',
      },
    ]);
    expect(stats[0]?.key).toBe(`tv-web|${WEB_FLAKY}`);
  });

  test('normaliseMessage drops what changes between runs', () => {
    expect(
      normaliseMessage(
        'run 1797571959914 at 0x7ffe12ab failed after 2.5 s in 3f2a9c1e-1111-4222-8333-444455556666',
      ),
    ).toBe('run N at <hex> failed after N s in <id>');
  });
});

describe('pass rate per scenario and platform (main only)', () => {
  test('the first attempt in which the platform ran, all tests of the scenario passing', () => {
    const records = [
      ci({
        run_id: 1,
        created_at: at(1),
        tests: [
          tc('ios', 'test_VOTE_003_x__a', { result: 'failed' }),
          tc('ios', 'test_VOTE_003_x__b'),
        ],
      }),
      ci({
        run_id: 1,
        attempt: 2,
        created_at: at(1),
        tests: [tc('ios', 'test_VOTE_003_x__a'), tc('ios', 'test_VOTE_003_x__b')],
      }),
      ci({
        run_id: 2,
        created_at: at(2),
        tests: [tc('ios', 'test_VOTE_003_x__a'), tc('ios', 'test_VOTE_003_x__b')],
      }),
      ci({
        run_id: 3,
        created_at: at(3),
        branch: 'feature',
        event: 'pull_request',
        pr: 4,
        tests: [tc('ios', 'test_VOTE_003_x__a', { result: 'failed' })],
      }),
      ci({
        run_id: 4,
        created_at: at(4),
        tests: [tc('ios', 'test_preMatchHasNoAccessibilityIssues', { result: 'failed' })],
      }),
    ];
    expect(passRates(observe(records), 20)).toEqual([
      {
        scenario: 'VOTE-003',
        platform: 'ios',
        runs: 2,
        passed: 1,
        rate: 0.5,
        history: [false, true],
      },
    ]);
  });
});

describe('main pass rate (run level, first attempt)', () => {
  test('green when no job failed in attempt 1; cancelled-only runs and PR runs do not count', () => {
    const records = [
      ci({ run_id: 1, created_at: at(1), jobs: [job(JOB.node)] }),
      ci({
        run_id: 2,
        created_at: at(2),
        jobs: [job(JOB.node), job(JOB.ios, { conclusion: 'failure' })],
      }),
      ci({ run_id: 2, attempt: 2, created_at: at(2), jobs: [job(JOB.ios, { ran_in_attempt: 2 })] }),
      ci({ run_id: 3, created_at: at(3), jobs: [job(JOB.node, { conclusion: 'cancelled' })] }),
      ci({
        run_id: 4,
        created_at: at(4),
        event: 'pull_request',
        branch: 'x',
        pr: 1,
        jobs: [job(JOB.node, { conclusion: 'failure' })],
      }),
      ci({ run_id: 5, created_at: at(5), jobs: [job(JOB.node)] }),
    ];
    expect(mainPassRate(records, 20)).toEqual({
      runs: 3,
      green: 2,
      rate: 2 / 3,
      history: [true, false, true],
    });
    expect(mainPassRate(records, 1)).toMatchObject({ runs: 1, green: 1 });
  });
});

describe('failures: suspected and human labels, debt', () => {
  const rules: Rule[] = [
    {
      id: 'audit-timeout',
      label: 'environment',
      reason: 'r',
      match: { message: 'Audit failed to complete' },
    },
    {
      id: 'not-acquired',
      label: 'infra',
      reason: 'r',
      match: { kind: 'job', message: 'not acquired' },
    },
  ];
  const labels: HumanLabel[] = [
    { run_id: 3, test: 'VOTE', label: 'product', who: 'a', note: 'n', ref: 'r' },
  ];

  const records = [
    // main, attempt 1: an audit timeout (suspected environment), flaky (passes in attempt 2)
    ci({
      run_id: 1,
      created_at: at(1),
      tests: [
        tc('ios', 'test_pollOpenHasNoAccessibilityIssues', {
          index: 4,
          result: 'failed',
          message: 'Code=-56 "Audit failed to complete in time."',
        }),
      ],
    }),
    ci({
      run_id: 1,
      attempt: 2,
      created_at: at(1),
      tests: [tc('ios', 'test_pollOpenHasNoAccessibilityIssues', { index: 4 })],
    }),
    // main: an unexplained failure -> debt
    ci({
      run_id: 2,
      created_at: at(2),
      tests: [
        tc('tv-web', 'SYNC-002: missed events', {
          result: 'failed',
          message: 'expected 3 rows, got 2',
        }),
      ],
    }),
    // main: a human label wins
    ci({
      run_id: 3,
      created_at: at(3),
      tests: [tc('android', 'VOTE_001_x', { result: 'failed', message: 'counted twice' })],
    }),
    // PR: red, fixed by a new commit -> not debt
    ci({
      run_id: 4,
      created_at: at(4),
      branch: 'f',
      event: 'pull_request',
      pr: 9,
      sha: 'p1',
      tests: [tc('tv-web', 'VOTE-001: x', { result: 'failed' })],
    }),
    // main: a job that never got a runner; plan-check failing after it is a consequence
    ci({
      run_id: 5,
      created_at: at(5),
      jobs: [
        job(JOB.ios, { conclusion: 'failure', messages: ['The job was not acquired by Runner'] }),
        job(JOB.planCheck, {
          conclusion: 'failure',
          failed_step: 'Plan check (committed config, real reports)',
        }),
      ],
    }),
    // main: plan-check alone failing is its own failure
    ci({
      run_id: 6,
      created_at: at(6),
      jobs: [
        job(JOB.node),
        job(JOB.planCheck, {
          conclusion: 'failure',
          failed_step: 'Plan check (committed config, real reports)',
        }),
      ],
    }),
  ];
  const items = failures(records, runOutcomes(observe(records)), rules, labels, new Date(at(20)));

  test('one item per failed test, and per failed job no failed test explains', () => {
    expect(items.map((i) => [i.run_id, i.kind, i.test ?? i.job])).toEqual([
      [1, 'test', 'test_pollOpenHasNoAccessibilityIssues'],
      [2, 'test', 'SYNC-002: missed events'],
      [3, 'test', 'VOTE_001_x'],
      [4, 'test', 'VOTE-001: x'],
      [5, 'job', JOB.ios],
      [6, 'job', JOB.planCheck],
    ]);
  });

  test('labels: human over suspected, unmatched stays unlabelled', () => {
    const byRun = Object.fromEntries(
      items.map((i) => [i.run_id, [i.suspected?.rule ?? null, i.human?.label ?? null, i.label]]),
    );
    expect(byRun).toEqual({
      1: ['audit-timeout', null, 'environment'],
      2: [null, null, null],
      3: [null, 'product', 'product'],
      4: [null, null, null],
      5: ['not-acquired', null, 'infra'],
      6: [null, null, null],
    });
  });

  test('debt: unlabelled on main, or flaky anywhere; with its age in days', () => {
    expect(items.filter((i) => i.debt).map((i) => [i.run_id, i.age_days])).toEqual([
      [2, 18],
      [6, 14],
    ]);
    expect(items.find((i) => i.run_id === 1)?.flaky).toBe(true);
  });
});

describe('durations', () => {
  const now = new Date(at(60));
  const records: CiRecord[] = [];
  for (let d = 0; d < 60; d++) {
    const recent = d >= 30;
    records.push(
      ci({
        run_id: d + 1,
        created_at: at(d),
        jobs: [
          job(JOB.ios, {
            duration_s: (recent ? 1800 : 1000) + d,
            started_at: at(d),
            completed_at: at(d, 0.5),
          }),
          job(JOB.node, { duration_s: 300, started_at: at(d), completed_at: at(d, 0.1) }),
          job(JOB.parity, { conclusion: 'cancelled', duration_s: 5 }),
        ],
        tests: [
          tc('ios', 'test_VOTE_001_x', { duration_s: 20 }),
          tc('ios', 'test_VOTE_002_x', { duration_s: 30 }),
        ],
      }),
    );
  }

  test('p50 and p95 per job over the last 30 days, and the rise against the 30 days before', () => {
    const result = durations(records, now, 10);
    const ios = result.jobs.find((j) => j.name === JOB.ios);
    expect(ios).toMatchObject({
      recent: { n: 30, p50: 1844, p95: 1858 },
      previous: { n: 30, p50: 1014, p95: 1028 },
    });
    expect(ios?.growth).toBeCloseTo(1858 / 1028 - 1, 5);
    expect(result.jobs.find((j) => j.name === JOB.node)?.growth).toBe(0);
    expect(result.jobs.find((j) => j.name === JOB.parity)).toBeUndefined();
    expect(result.suites).toEqual([{ platform: 'ios', recent: { n: 30, p50: 50, p95: 50 } }]);
    expect(result.ciWall).toEqual({ n: 30, p50: 1800, p95: 1800 });
  });

  test('no growth below the minimum number of samples', () => {
    expect(
      durations(records.slice(-40), now, 15).jobs.find((j) => j.name === JOB.ios)?.growth,
    ).toBeNull();
  });
});

describe('time to first green per pull request', () => {
  test('from the first run of the PR to the end of its first green attempt; attempts counted', () => {
    const records = [
      ci({
        run_id: 1,
        pr: 7,
        event: 'pull_request',
        branch: 'f',
        created_at: at(1),
        jobs: [job(JOB.ios, { conclusion: 'failure', completed_at: at(1, 1) })],
      }),
      ci({
        run_id: 1,
        attempt: 2,
        pr: 7,
        event: 'pull_request',
        branch: 'f',
        created_at: at(1),
        jobs: [job(JOB.ios, { ran_in_attempt: 2, conclusion: 'failure', completed_at: at(1, 2) })],
      }),
      ci({
        run_id: 2,
        pr: 7,
        event: 'pull_request',
        branch: 'f',
        created_at: at(1, 3),
        jobs: [
          job(JOB.ios, { completed_at: at(1, 4) }),
          job(JOB.node, { conclusion: 'skipped', completed_at: null }),
        ],
      }),
      ci({
        run_id: 3,
        pr: 7,
        event: 'pull_request',
        branch: 'f',
        created_at: at(2),
        jobs: [job(JOB.ios, { completed_at: at(2, 1) })],
      }),
      ci({
        run_id: 4,
        pr: 8,
        event: 'pull_request',
        branch: 'g',
        created_at: at(3),
        jobs: [job(JOB.ios, { conclusion: 'failure' })],
      }),
    ];
    expect(timeToGreen(records)).toEqual([
      { pr: 7, first_run_at: at(1), green_at: at(1, 4), hours: 4, attempts: 3 },
      { pr: 8, first_run_at: at(3), green_at: null, hours: null, attempts: 1 },
    ]);
  });
});

describe('parity, mutation runs, chaos, quarantine', () => {
  test("parity per platform from the newest main run: the e2e job's parity step and the parity job", () => {
    const step = (name: string, conclusion: string) => ({ name, conclusion, duration_s: 3 });
    const records = [
      ci({
        run_id: 1,
        created_at: at(1),
        jobs: [
          job(JOB.web, { steps: [step('Migration parity (overlay v1 against v2)', 'failure')] }),
        ],
      }),
      ci({
        run_id: 2,
        created_at: at(2),
        jobs: [
          job(JOB.web, { steps: [step('Migration parity (overlay v1 against v2)', 'success')] }),
          job(JOB.android, {
            steps: [step('Migration parity on Android (overlay v1 against v2)', 'failure')],
          }),
          job(JOB.parity, { conclusion: 'failure' }),
        ],
      }),
      ci({
        run_id: 3,
        created_at: at(3),
        branch: 'x',
        event: 'pull_request',
        pr: 2,
        jobs: [
          job(JOB.web, { steps: [step('Migration parity (overlay v1 against v2)', 'failure')] }),
        ],
      }),
    ];
    expect(parityHealth(records)).toEqual({
      run_id: 2,
      created_at: at(2),
      job: 'failure',
      platforms: { 'tv-web': 'success', android: 'failure', ios: null },
    });
    expect(parityHealth([])).toBeNull();
  });

  test('mutation runs: caught when the iOS UI test job failed', () => {
    const records = [
      ci({
        run_id: 1,
        event: 'workflow_dispatch',
        mutation: 'f',
        created_at: at(1),
        jobs: [job(JOB.ios, { conclusion: 'failure' })],
      }),
      ci({
        run_id: 2,
        event: 'workflow_dispatch',
        mutation: 'g',
        created_at: at(2),
        jobs: [job(JOB.ios)],
      }),
    ];
    expect(mutationRuns(records)).toEqual([
      { run_id: 2, mutation: 'g', created_at: at(2), conclusion: 'success', caught: false },
      { run_id: 1, mutation: 'f', created_at: at(1), conclusion: 'failure', caught: true },
    ]);
  });

  test('chaos: the newest run, nightly failures in a row, CH-003 p95 series', () => {
    const records = [
      chaos({ run_id: 1, created_at: at(1), ch003_p95_ms: 800 }),
      chaos({ run_id: 2, created_at: at(2), job_conclusion: 'failure', ch003_p95_ms: 2310 }),
      chaos({
        run_id: 3,
        created_at: at(2, 5),
        event: 'pull_request',
        job_conclusion: 'success',
        ch003_p95_ms: 700,
      }),
      chaos({
        run_id: 4,
        created_at: at(3),
        job_conclusion: null,
        experiments: [
          { id: 'CH-001', verdict: 'fail', passed: 0, iterations: 1, numbers: {}, failures: ['x'] },
        ],
        ch003_p95_ms: null,
      }),
    ];
    const view = chaosView(records);
    expect(view.latest?.run_id).toBe(4);
    expect(view.consecutiveNightlyFailures).toBe(2);
    expect(view.nightlyRuns).toBe(3);
    expect(view.ch003).toEqual([
      { at: at(1), p95_ms: 800 },
      { at: at(2), p95_ms: 2310 },
      { at: at(2, 5), p95_ms: 700 },
    ]);
    expect(chaosView([])).toEqual({
      latest: null,
      consecutiveNightlyFailures: 0,
      nightlyRuns: 0,
      ch003: [],
    });
  });

  test('quarantine: days left (valid through the expiry day, UTC), expired, and flaky tests not quarantined', () => {
    const entries: QuarantineEntry[] = [
      {
        scenario: 'VOTE-003',
        platform: 'ios',
        owner: 'ios-team',
        expires: '2026-12-21',
        issue: 'https://example.test/1',
      },
      {
        scenario: 'SYNC-002',
        platform: 'tv-web',
        owner: 'web-team',
        expires: '2026-12-19',
        issue: 'https://example.test/2',
      },
    ];
    const flaky = [
      {
        key: 'ios|test_VOTE_003_x__a',
        kind: 'test' as const,
        name: 'test_VOTE_003_x__a',
        platform: 'ios' as const,
        scenario: 'VOTE-003',
        runs: 10,
        flaky: 1,
        failed: 0,
        rate: 0.1,
        groups: [],
        last_flaky_at: at(19),
      },
      {
        key: 'ios|test_FLAG_001_x',
        kind: 'test' as const,
        name: 'test_FLAG_001_x',
        platform: 'ios' as const,
        scenario: 'FLAG-001',
        runs: 10,
        flaky: 2,
        failed: 0,
        rate: 0.2,
        groups: [],
        last_flaky_at: at(19),
      },
      {
        key: 'ios|test_preMatch',
        kind: 'test' as const,
        name: 'test_preMatch',
        platform: 'ios' as const,
        scenario: null,
        runs: 10,
        flaky: 1,
        failed: 0,
        rate: 0.1,
        groups: [],
        last_flaky_at: at(19),
      },
      {
        key: 'job|x',
        kind: 'job' as const,
        name: 'x',
        platform: null,
        scenario: null,
        runs: 10,
        flaky: 1,
        failed: 0,
        rate: 0.1,
        groups: [],
        last_flaky_at: at(19),
      },
      {
        key: 'tv-web|SYNC-001: y',
        kind: 'test' as const,
        name: 'SYNC-001: y',
        platform: 'tv-web' as const,
        scenario: 'SYNC-001',
        runs: 10,
        flaky: 0,
        failed: 1,
        rate: 0,
        groups: [],
        last_flaky_at: null,
      },
    ];
    const view = quarantineView(entries, flaky, new Date('2026-12-20T12:00:00Z'));
    expect(view.entries.map((e) => [e.scenario, e.days_left, e.expired])).toEqual([
      ['VOTE-003', 1, false],
      ['SYNC-002', -1, true],
    ]);
    expect(view.flakyNotQuarantined.map((f) => f.name)).toEqual([
      'test_FLAG_001_x',
      'test_preMatch',
    ]);
  });
});
