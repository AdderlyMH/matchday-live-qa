/** Builders for records in tests: defaults that read like a real CI run, overridden per test. */
import type { ChaosRecord, CiRecord, JobRecord, Platform, TestRecord } from '../../src/types';
import { CHAOS_SCHEMA, CI_SCHEMA } from '../../src/types';

export const JOB = {
  node: 'Lint, typecheck and test (Node workspaces)',
  web: 'tv-web end to end (Puppeteer against the Compose stack)',
  android: 'Android instrumented tests (emulator against the Compose stack)',
  androidUnit: 'Android unit tests, lint and debug build (no emulator)',
  ios: 'iOS UI tests (XCUITest on the simulator against live-sim, vote-service and net-switch)',
  planCheck: 'Plan check (scenario x platform matrix from tv-web, android and ios)',
  parity: 'Migration parity (tv-web, android and ios traces)',
} as const;

const PLATFORM_JOB: Record<Platform, string> = {
  'tv-web': JOB.web,
  android: JOB.android,
  ios: JOB.ios,
};

export function job(name: string, partial: Partial<JobRecord> = {}): JobRecord {
  return {
    name,
    conclusion: 'success',
    ran_in_attempt: 1,
    started_at: '2026-12-19T10:00:00Z',
    completed_at: '2026-12-19T10:10:00Z',
    duration_s: 600,
    failed_step: null,
    steps: [],
    messages: [],
    ...partial,
  };
}

export function test(
  platform: Platform,
  name: string,
  partial: Partial<TestRecord> = {},
): TestRecord {
  const scenario = /(?<![A-Za-z0-9])([A-Z]{2,6})[-_](\d{3})/.exec(name);
  return {
    platform,
    scenario: scenario ? `${scenario[1]}-${scenario[2]}` : null,
    name,
    classname: 'Suite',
    index: 1,
    result: 'passed',
    duration_s: 10,
    message: null,
    ...partial,
  };
}

export interface RunSpec extends Partial<Omit<CiRecord, 'jobs' | 'tests'>> {
  jobs?: JobRecord[];
  tests?: TestRecord[];
}

/** A CI record; with no jobs given, one passing job per platform whose tests are given. */
export function ci(spec: RunSpec = {}): CiRecord {
  const attempt = spec.attempt ?? 1;
  const tests = spec.tests ?? [];
  const platforms = [...new Set(tests.map((t) => t.platform))];
  const jobs =
    spec.jobs ??
    platforms.map((p) =>
      job(PLATFORM_JOB[p], {
        ran_in_attempt: attempt,
        conclusion: tests.some((t) => t.platform === p && t.result === 'failed')
          ? 'failure'
          : 'success',
      }),
    );
  return {
    schema: CI_SCHEMA,
    kind: 'ci',
    run_id: 1000,
    sha: 'sha-1',
    branch: 'main',
    pr: null,
    event: 'push',
    created_at: '2026-12-19T10:00:00Z',
    attempt_started_at: '2026-12-19T10:00:00Z',
    recorded_at: '2026-12-19T10:30:00Z',
    source: 'live',
    problems: [],
    mutation: null,
    junit: {
      'tv-web': platforms.includes('tv-web') ? 'read' : 'missing',
      android: platforms.includes('android') ? 'read' : 'missing',
      ios: platforms.includes('ios') ? 'read' : 'missing',
    },
    ...spec,
    attempt,
    jobs,
    tests,
  };
}

export function chaos(partial: Partial<ChaosRecord> = {}): ChaosRecord {
  return {
    schema: CHAOS_SCHEMA,
    kind: 'chaos',
    run_id: 5000,
    attempt: 1,
    sha: 'sha-1',
    branch: 'main',
    pr: null,
    event: 'schedule',
    created_at: '2026-12-19T03:37:00Z',
    attempt_started_at: '2026-12-19T03:37:00Z',
    recorded_at: '2026-12-19T04:20:00Z',
    source: 'live',
    problems: [],
    job_conclusion: 'success',
    experiments: [
      {
        id: 'CH-003',
        verdict: 'pass',
        passed: 1,
        iterations: 1,
        numbers: { 'attempt_ms.p95': 880 },
        failures: [],
      },
    ],
    ch003_p95_ms: 880,
    ...partial,
  };
}

/** An ISO time `days` days and `hours` hours after 2026-12-01T00:00Z. */
export function at(days: number, hours = 0): string {
  return new Date(Date.UTC(2026, 11, 1) + days * 86_400_000 + hours * 3_600_000).toISOString();
}
