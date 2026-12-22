import type { AlertRule, QuarantineEntry } from '../../src/config';
import { compare, evaluateAlerts, type AlertContext } from '../../src/alerts';
import { at, chaos, ci, job, JOB, test as tc } from '../support/build';

const rule = (partial: Partial<AlertRule> & Pick<AlertRule, 'metric'>): AlertRule => ({
  name: partial.metric.replace(/_/g, '-'),
  window: { runs: 20 },
  op: '>',
  threshold: 0,
  min_samples: 0,
  severity: 'medium',
  description: 'd',
  ...partial,
});

const context = (partial: Partial<AlertContext> = {}): AlertContext => ({
  ci: [],
  chaos: [],
  rules: [],
  labels: [],
  quarantine: [],
  now: new Date(at(40)),
  ...partial,
});

/** `n` main runs, one per day from day 0; `red` lists the runs (1-based) whose ios job failed. */
function mainRuns(n: number, red: number[] = []): ReturnType<typeof ci>[] {
  return Array.from({ length: n }, (_, i) =>
    ci({
      run_id: i + 1,
      sha: `s${i + 1}`,
      created_at: at(i),
      jobs: [
        job(JOB.node),
        job(JOB.ios, { conclusion: red.includes(i + 1) ? 'failure' : 'success' }),
      ],
    }),
  );
}

test('compare', () => {
  expect([
    compare(1, '<', 2),
    compare(2, '<=', 2),
    compare(3, '>', 2),
    compare(2, '>=', 2),
    compare(1, '>', 2),
  ]).toEqual([true, true, true, true, false]);
});

describe('main_pass_rate < 0.95 over 20 runs (min 10)', () => {
  const alert = rule({
    metric: 'main_pass_rate',
    window: { runs: 20 },
    op: '<',
    threshold: 0.95,
    min_samples: 10,
  });

  test('one red run in 20 is 95 %: does not fire; two do', () => {
    expect(evaluateAlerts([alert], context({ ci: mainRuns(20, [5]) }))[0]).toMatchObject({
      status: 'ok',
      value: 0.95,
      samples: 20,
    });
    const two = evaluateAlerts([alert], context({ ci: mainRuns(20, [5, 17]) }))[0];
    expect(two).toMatchObject({ status: 'firing', firing: true, value: 0.9 });
    expect(two?.details).toEqual([
      '2 of the last 20 main runs had a failed job in their first attempt: runs 5, 17',
    ]);
  });

  test('below min_samples it never fires', () => {
    expect(evaluateAlerts([alert], context({ ci: mainRuns(5, [1, 2, 3]) }))[0]).toMatchObject({
      status: 'insufficient',
      firing: false,
      samples: 5,
    });
  });
});

describe('test_flake_rate_max > 0.05 over 30 runs (min 10)', () => {
  const alert = rule({
    metric: 'test_flake_rate_max',
    window: { runs: 30 },
    op: '>',
    threshold: 0.05,
    min_samples: 10,
  });
  const runs = (flakyRuns: number[]) =>
    Array.from({ length: 30 }, (_, i) => {
      const run = i + 1;
      const flaky = flakyRuns.includes(run);
      return [
        ci({
          run_id: run,
          sha: `s${run}`,
          created_at: at(i),
          tests: [
            tc(
              'ios',
              'test_FLAG_001_x',
              flaky ? { result: 'failed', message: 'not within 20 s' } : {},
            ),
          ],
        }),
        ...(flaky
          ? [
              ci({
                run_id: run,
                attempt: 2,
                sha: `s${run}`,
                created_at: at(i),
                tests: [tc('ios', 'test_FLAG_001_x')],
              }),
            ]
          : []),
      ];
    }).flat();

  test('one flaky run in 30 (3.3 %) does not fire; two (6.7 %) do, naming the test', () => {
    expect(evaluateAlerts([alert], context({ ci: runs([12]) }))[0]).toMatchObject({ status: 'ok' });
    const fired = evaluateAlerts([alert], context({ ci: runs([12, 25]) }))[0];
    expect(fired).toMatchObject({ status: 'firing' });
    expect(fired?.value).toBeCloseTo(2 / 30);
    // Tests only: the iOS job flaked twice too, but a job is not a test.
    expect(fired?.details).toEqual(['ios test_FLAG_001_x: 2 of 30 runs flaky (6.7 %)']);
  });

  test('a key with fewer runs than min_samples is not counted', () => {
    expect(
      evaluateAlerts([alert], context({ ci: runs([1, 2]).filter((r) => r.run_id <= 5) }))[0],
    ).toMatchObject({ status: 'insufficient', samples: 0 });
  });
});

describe('job_p95_growth > 0.5, last 30 days against the 30 before (min 10 each)', () => {
  const alert = rule({
    metric: 'job_p95_growth',
    window: { days: 30 },
    op: '>',
    threshold: 0.5,
    min_samples: 10,
  });
  const records = (recentSeconds: number) =>
    Array.from({ length: 60 }, (_, d) =>
      ci({
        run_id: d + 1,
        created_at: at(d),
        jobs: [job(JOB.ios, { duration_s: d >= 30 ? recentSeconds : 1200 })],
      }),
    );

  test('+40 % does not fire, +60 % does', () => {
    const now = new Date(at(60));
    expect(evaluateAlerts([alert], context({ ci: records(1680), now }))[0]).toMatchObject({
      status: 'ok',
    });
    const fired = evaluateAlerts([alert], context({ ci: records(1920), now }))[0];
    expect(fired).toMatchObject({ status: 'firing' });
    expect(fired?.value).toBeCloseTo(0.6);
    expect(fired?.details).toEqual([`${JOB.ios}: p95 1200 s -> 1920 s (+60 %)`]);
  });

  test('not enough history: insufficient', () => {
    expect(
      evaluateAlerts([alert], context({ ci: records(1920).slice(45), now: new Date(at(60)) }))[0],
    ).toMatchObject({ status: 'insufficient' });
  });
});

describe('unlabelled_failure_max_age_days > 7', () => {
  const alert = rule({
    metric: 'unlabelled_failure_max_age_days',
    window: { days: 90 },
    op: '>',
    threshold: 7,
  });

  test('the oldest unlabelled failure on main decides; a labelled one does not count', () => {
    const records = [
      ci({
        run_id: 1,
        created_at: at(30),
        tests: [tc('tv-web', 'SYNC-002: x', { result: 'failed', message: 'expected 3 rows' })],
      }),
      ci({
        run_id: 2,
        created_at: at(35),
        tests: [tc('tv-web', 'SYNC-001: y', { result: 'failed' })],
      }),
    ];
    const fired = evaluateAlerts([alert], context({ ci: records }))[0];
    expect(fired).toMatchObject({ status: 'firing', value: 10 });
    expect(fired?.details).toEqual([
      'run 1 attempt 1, tv-web SYNC-002: x (10 days): expected 3 rows',
      'run 2 attempt 1, tv-web SYNC-001: y (5 days): (no message)',
    ]);
    const labelled = evaluateAlerts(
      [alert],
      context({
        ci: records,
        labels: [{ run_id: 1, test: 'SYNC', label: 'product', who: 'a', note: 'n', ref: 'r' }],
      }),
    )[0];
    expect(labelled).toMatchObject({ status: 'ok', value: 5 });
  });

  test('no debt: 0 days, ok', () => {
    expect(evaluateAlerts([alert], context())[0]).toMatchObject({ status: 'ok', value: 0 });
  });
});

describe('chaos_consecutive_failures >= 2 and quarantine_expired > 0', () => {
  test('two failed nightly runs in a row fire; one does not', () => {
    const alert = rule({
      metric: 'chaos_consecutive_failures',
      window: { runs: 10 },
      op: '>=',
      threshold: 2,
      min_samples: 2,
    });
    const runs = [
      chaos({ run_id: 1, created_at: at(1) }),
      chaos({ run_id: 2, created_at: at(2), job_conclusion: 'failure' }),
    ];
    expect(evaluateAlerts([alert], context({ chaos: runs }))[0]).toMatchObject({
      status: 'ok',
      value: 1,
    });
    const fired = evaluateAlerts(
      [alert],
      context({
        chaos: [...runs, chaos({ run_id: 3, created_at: at(3), job_conclusion: 'failure' })],
      }),
    )[0];
    expect(fired).toMatchObject({
      status: 'firing',
      value: 2,
      details: ['failed nightly runs, newest first: 3, 2'],
    });
    expect(evaluateAlerts([alert], context({ chaos: [runs[1]!] }))[0]).toMatchObject({
      status: 'insufficient',
    });
  });

  test('an entry past its expiry day fires', () => {
    const alert = rule({
      metric: 'quarantine_expired',
      window: { days: 0 },
      op: '>',
      threshold: 0,
    });
    const quarantine: QuarantineEntry[] = [
      {
        scenario: 'VOTE-002',
        platform: 'tv-web',
        owner: 'web',
        expires: '2026-12-31',
        issue: 'https://example.test/1',
      },
      {
        scenario: 'SYNC-001',
        platform: 'ios',
        owner: 'ios',
        expires: '2027-02-01',
        issue: 'https://example.test/2',
      },
    ];
    expect(
      evaluateAlerts([alert], context({ quarantine, now: new Date('2026-12-31T23:00:00Z') }))[0],
    ).toMatchObject({ status: 'ok', value: 0 });
    expect(
      evaluateAlerts([alert], context({ quarantine, now: new Date('2027-01-01T00:30:00Z') }))[0],
    ).toMatchObject({
      status: 'firing',
      value: 1,
      details: ['VOTE-002 on tv-web expired 2026-12-31 (owner web, https://example.test/1)'],
    });
  });
});
