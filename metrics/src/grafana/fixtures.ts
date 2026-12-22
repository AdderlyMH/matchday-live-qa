/**
 * The alert-parity fixtures (docs/adr/0017-grafana-as-code.md): three
 * histories, built so that the TypeScript evaluator (src/alerts.ts) puts
 * every rule of metrics/alerts.yaml in one state:
 *
 *   firing        every alert fires
 *   ok            no alert fires, and each value sits ON its threshold where it can
 *                 (main pass rate 0.95, flake rate 0.05, p95 growth 0.5, debt age 7 days,
 *                 quarantine 0 expired), so a rule whose operator is off by its "="
 *                 fires here
 *   insufficient  each alert with a min_samples above 0 has one sample too few;
 *                 the two with min_samples 0 (unlabelled-failures, quarantine-expired)
 *                 cannot lack data and are ok
 *
 * The firing values sit one step past the threshold (pass rate 0.9, flake
 * rate 0.1, growth 1.0, debt 8 days, 2 nightly chaos failures in a row, 1
 * expired entry), so a threshold moved past them stops the alert. The
 * numbers assume the committed alerts.yaml; fixtures.test.ts checks that the
 * evaluator really gives these states, so a change of alerts.yaml that
 * breaks a fixture is seen there first.
 */
import type { HumanLabel, QuarantineEntry } from '../config';
import type { History } from '../history';
import type { ChaosRecord, CiRecord, JobRecord, TestRecord } from '../types';
import { CHAOS_SCHEMA, CI_SCHEMA } from '../types';

export const PARITY_NOW = new Date('2026-12-20T12:00:00Z');
const DAY = 86_400_000;

export type WorldName = 'firing' | 'ok' | 'insufficient';

export interface World {
  name: WorldName;
  history: History;
  labels: HumanLabel[];
  quarantine: QuarantineEntry[];
  now: Date;
}

const JOB = {
  node: 'Lint, typecheck and test (Node workspaces)',
  smoke: 'Compose stack smoke test',
  web: 'tv-web end to end (Puppeteer against the Compose stack)',
};

/** `days` (may be fractional) before PARITY_NOW. */
const ago = (days: number): string => new Date(PARITY_NOW.getTime() - days * DAY).toISOString();

function job(name: string, conclusion: string, attempt: number, duration = 60): JobRecord {
  return {
    name,
    conclusion,
    ran_in_attempt: attempt,
    started_at: null,
    completed_at: null,
    duration_s: duration,
    failed_step: conclusion === 'failure' ? 'Test' : null,
    steps: [],
    messages: conclusion === 'failure' ? ['Error: an assertion failed'] : [],
  };
}

function record(
  run_id: number,
  created_at: string,
  spec: {
    event: 'push' | 'pull_request';
    attempt?: number;
    jobs: JobRecord[];
    tests?: TestRecord[];
  },
): CiRecord {
  return {
    schema: CI_SCHEMA,
    kind: 'ci',
    run_id,
    attempt: spec.attempt ?? 1,
    sha: `sha-${run_id}`,
    branch: spec.event === 'push' ? 'main' : 'feature',
    pr: spec.event === 'push' ? null : 7,
    event: spec.event,
    created_at,
    attempt_started_at: created_at,
    recorded_at: created_at,
    source: 'live',
    problems: [],
    mutation: null,
    jobs: spec.jobs,
    tests: spec.tests ?? [],
    junit: {
      'tv-web': spec.tests ? 'read' : 'missing',
      android: 'missing',
      ios: 'missing',
    },
  };
}

/**
 * Main runs (push to main, first attempt), newest last. `red` of them fail
 * one job; the red ones are `redAgeDays` old, the green ones from 1 to 6
 * days old. Each red run is one unlabelled failure on main: reliability debt.
 */
function mainRuns(firstId: number, total: number, red: number, redAgeDays: number): CiRecord[] {
  return Array.from({ length: total }, (_, i) => {
    const isRed = i < red;
    return record(firstId + i, ago(isRed ? redAgeDays + i * 0.01 : 6 - i * 0.2), {
      event: 'push',
      jobs: [job(JOB.node, isRed ? 'failure' : 'success', 1)],
    });
  });
}

const FLAKY_TEST = 'VOTE_001_memberVotesOnceAndTheTallyCountsIt';

function webTest(result: 'passed' | 'failed'): TestRecord {
  return {
    platform: 'tv-web',
    scenario: 'VOTE-001',
    name: FLAKY_TEST,
    classname: 'e2e',
    index: 1,
    result,
    duration_s: 5,
    message: result === 'failed' ? 'expected the tally to show 1' : null,
  };
}

/**
 * Pull-request runs of the tv-web e2e job, one test each: `flaky` of them
 * failed in attempt 1 and passed in attempt 2 (flaky by attempts). Labelled
 * `test` in the world's labels, so they are not debt.
 */
function flakeRuns(firstId: number, runs: number, flaky: number): CiRecord[] {
  const out: CiRecord[] = [];
  for (let i = 0; i < runs; i++) {
    const at = ago(5 - i * 0.2);
    if (i < flaky) {
      out.push(
        record(firstId + i, at, {
          event: 'pull_request',
          jobs: [job(JOB.web, 'failure', 1)],
          tests: [webTest('failed')],
        }),
        record(firstId + i, at, {
          event: 'pull_request',
          attempt: 2,
          jobs: [job(JOB.web, 'success', 2)],
          tests: [webTest('passed')],
        }),
      );
    } else {
      out.push(
        record(firstId + i, at, {
          event: 'pull_request',
          jobs: [job(JOB.web, 'success', 1)],
          tests: [webTest('passed')],
        }),
      );
    }
  }
  return out;
}

/**
 * The smoke job's durations: `previous` runs 31 to 59 days ago at 100 s and
 * `recent` runs in the last 30 days at `recentSeconds` (p95 growth =
 * recentSeconds / 100 - 1). Pull requests, so the main pass rate is not touched.
 */
function durationRuns(
  firstId: number,
  previous: number,
  recent: number,
  recentSeconds: number,
): CiRecord[] {
  return [
    ...Array.from({ length: previous }, (_, i) =>
      record(firstId + i, ago(40 + i * 0.5), {
        event: 'pull_request',
        jobs: [job(JOB.smoke, 'success', 1, 100)],
      }),
    ),
    ...Array.from({ length: recent }, (_, i) =>
      record(firstId + 100 + i, ago(10 + i * 0.5), {
        event: 'pull_request',
        jobs: [job(JOB.smoke, 'success', 1, recentSeconds)],
      }),
    ),
  ];
}

/** Scheduled chaos runs, newest first: true = the run failed. */
function nightly(firstId: number, failed: boolean[]): ChaosRecord[] {
  return failed.map((f, i) => {
    const at = ago(i + 0.4);
    return {
      schema: CHAOS_SCHEMA,
      kind: 'chaos',
      run_id: firstId + i,
      attempt: 1,
      sha: `chaos-${firstId + i}`,
      branch: 'main',
      pr: null,
      event: 'schedule',
      created_at: at,
      attempt_started_at: at,
      recorded_at: at,
      source: 'live',
      problems: [],
      job_conclusion: f ? 'failure' : 'success',
      experiments: [],
      ch003_p95_ms: null,
    };
  });
}

const FLAKE_LABEL: HumanLabel = {
  pr: 7,
  test: `^${FLAKY_TEST}$`,
  label: 'test',
  who: 'parity-fixture',
  note: 'A labelled flaky test: it is in the flake rate, never in the debt.',
  ref: 'metrics/src/grafana/fixtures.ts',
};

function quarantine(expiresInDays: number): QuarantineEntry {
  return {
    scenario: 'SYNC-002',
    platform: 'android',
    owner: 'parity-fixture',
    expires: new Date(PARITY_NOW.getTime() + expiresInDays * DAY).toISOString().slice(0, 10),
    issue: 'https://example.invalid/issues/1',
  };
}

function world(
  name: WorldName,
  ci: CiRecord[],
  chaos: ChaosRecord[],
  entries: QuarantineEntry[],
): World {
  return {
    name,
    history: { ci, chaos, rollups: [], problems: [] },
    labels: [FLAKE_LABEL],
    quarantine: entries,
    now: PARITY_NOW,
  };
}

export function parityWorlds(): World[] {
  return [
    world(
      'firing',
      [
        // 18 of 20 green: 0.90 (< 0.95); the 2 red ones are 8 days old: debt age 8 (> 7).
        ...mainRuns(1000, 20, 2, 8),
        // 2 of 20 flaky: 0.10 (> 0.05).
        ...flakeRuns(2000, 20, 2),
        // p95 100 s -> 200 s: growth 1.0 (> 0.5).
        ...durationRuns(3000, 10, 10, 200),
      ],
      // The two newest nightly runs failed: 2 (>= 2).
      nightly(4000, [true, true, false]),
      // Expired yesterday: 1 (> 0).
      [quarantine(-1)],
    ),
    world(
      'ok',
      [
        // 19 of 20 green: 0.95, on the threshold (not < 0.95); the red one 7 days old: 7 (not > 7).
        ...mainRuns(1000, 20, 1, 7),
        // 1 of 20 flaky: 0.05 (not > 0.05).
        ...flakeRuns(2000, 20, 1),
        // p95 100 s -> 150 s: growth 0.5 (not > 0.5).
        ...durationRuns(3000, 10, 10, 150),
      ],
      // Only the newest nightly run failed: 1 (not >= 2).
      nightly(4000, [true, false, false]),
      // Expires today: not expired, 0 (not > 0).
      [quarantine(0)],
    ),
    world(
      'insufficient',
      [
        // 9 main runs (min 10), all green.
        ...mainRuns(1000, 9, 0, 0),
        // The test ran in 19 runs (min 20).
        ...flakeRuns(2000, 19, 1),
        // 9 recent samples (min 10 in each window).
        ...durationRuns(3000, 10, 9, 200),
      ],
      // One nightly run (min 2).
      nightly(4000, [true]),
      [],
    ),
  ];
}

/** What the evaluator must say in each world (fixtures.test.ts checks it without Grafana). */
export const INTENDED: Record<WorldName, Record<string, 'firing' | 'ok' | 'insufficient'>> = {
  firing: {
    'main-pass-rate': 'firing',
    'test-flake-rate': 'firing',
    'job-p95-regression': 'firing',
    'unlabelled-failures': 'firing',
    'chaos-nightly': 'firing',
    'quarantine-expired': 'firing',
  },
  ok: {
    'main-pass-rate': 'ok',
    'test-flake-rate': 'ok',
    'job-p95-regression': 'ok',
    'unlabelled-failures': 'ok',
    'chaos-nightly': 'ok',
    'quarantine-expired': 'ok',
  },
  insufficient: {
    'main-pass-rate': 'insufficient',
    'test-flake-rate': 'insufficient',
    'job-p95-regression': 'insufficient',
    'unlabelled-failures': 'ok',
    'chaos-nightly': 'insufficient',
    'quarantine-expired': 'ok',
  },
};
