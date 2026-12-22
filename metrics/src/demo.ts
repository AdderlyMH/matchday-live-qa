/**
 * A generated history for trying the page and the alerts without GitHub
 * (`npm run metrics:site` and `npm run metrics:alerts -- --dry-run` with no
 * --data). Deterministic (a seeded generator), clearly marked as demo data
 * on the page, and refused inside GitHub Actions (main.ts). The incidents in
 * it are the kinds this project has met: FLAG-001 not ready on the first
 * test, the iOS audit timeout, a control call timing out, the macOS runner
 * not acquired, Maven Central 429, and one unlabelled failure on main.
 */
import type { History } from './history';
import type { ChaosRecord, CiRecord, JobRecord, Platform, TestRecord } from './types';
import { CHAOS_SCHEMA, CI_SCHEMA } from './types';

const SCENARIOS = [
  'FLAG-001',
  'FOCUS-001',
  'PARITY-001',
  'SYNC-001',
  'SYNC-002',
  'SYNC-003',
  'VOTE-001',
  'VOTE-002',
  'VOTE-003',
  'VOTE-004',
  'VOTE-005',
];
const JOBS = {
  node: 'Lint, typecheck and test (Node workspaces)',
  contracts: 'Contracts (drift, compatibility, pact files, provider verification of every pact)',
  web: 'tv-web end to end (Puppeteer against the Compose stack)',
  androidUnit: 'Android unit tests, lint and debug build (no emulator)',
  android: 'Android instrumented tests (emulator against the Compose stack)',
  ios: 'iOS UI tests (XCUITest on the simulator against live-sim, vote-service and net-switch)',
  planCheck: 'Plan check (scenario x platform matrix from tv-web, android and ios)',
  parity: 'Migration parity (tv-web, android and ios traces)',
};

/** A small linear congruential generator: the same sequence every time. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function testName(platform: Platform, id: string, variant = ''): string {
  const under = id.replace('-', '_');
  if (platform === 'tv-web') return `${id}: shared scenario${variant ? ` [${variant}]` : ''}`;
  if (platform === 'android') return `${under}_sharedScenario${variant ? `__${variant}` : ''}`;
  return `test_${under}_sharedScenario${variant ? `__${variant}` : ''}`;
}

function suite(platform: Platform): string[] {
  const names = SCENARIOS.flatMap((id) =>
    id === 'VOTE-003'
      ? [testName(platform, id, 'a'), testName(platform, id, 'b')]
      : [testName(platform, id)],
  );
  if (platform === 'tv-web') names.push('AXE-001: no axe violations');
  if (platform === 'ios')
    names.push('test_pollOpenHasNoAccessibilityIssues', 'test_resultsHaveNoAccessibilityIssues');
  return names;
}

interface Fault {
  platform?: Platform;
  test?: string;
  job?: string;
  message: string;
  index1?: boolean;
}

export function demoHistory(now: Date, days = 45): History {
  const rand = generator(20261221);
  const ci: CiRecord[] = [];
  const chaos: ChaosRecord[] = [];
  let runId = 4_000_000;
  const start =
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - days * 86_400_000;

  const attempt = (
    created: number,
    base: Omit<
      CiRecord,
      'attempt' | 'jobs' | 'tests' | 'junit' | 'attempt_started_at' | 'recorded_at'
    >,
    n: number,
    faults: Fault[],
    carried: string[],
  ): CiRecord => {
    const startedAt = created + (n - 1) * 3_600_000;
    const jobs: JobRecord[] = Object.values(JOBS).map((name) => {
      const ran = carried.includes(name) ? 1 : n;
      const fault = faults.find(
        (f) =>
          f.job === name ||
          (f.platform !== undefined &&
            name === { 'tv-web': JOBS.web, android: JOBS.android, ios: JOBS.ios }[f.platform]),
      );
      const typical =
        name === JOBS.ios
          ? 1900 + ((startedAt - start) / 86_400_000) * 6
          : name === JOBS.android
            ? 1500
            : name === JOBS.web
              ? 700
              : 300;
      const duration = Math.round(typical * (0.9 + rand() * 0.25));
      const begin = new Date(startedAt + 60_000).toISOString();
      const notAcquired = fault?.job === name && /not acquired/.test(fault.message);
      const end = notAcquired ? null : new Date(startedAt + 60_000 + duration * 1000).toISOString();
      const conclusion = fault ? 'failure' : 'success';
      return {
        name,
        conclusion,
        ran_in_attempt: ran,
        started_at: begin,
        completed_at: end,
        duration_s: notAcquired ? null : duration,
        failed_step: fault && !notAcquired ? (fault.platform ? 'Run the UI tests' : 'Build') : null,
        steps:
          name === JOBS.web || name === JOBS.android || name === JOBS.ios
            ? [
                {
                  name: 'Migration parity (overlay v1 against v2)',
                  conclusion: 'success',
                  duration_s: 4,
                },
              ]
            : [],
        messages:
          fault?.job === name
            ? [fault.message]
            : fault
              ? ['Process completed with exit code 1.']
              : [],
      };
    });
    const tests: TestRecord[] = [];
    const junit: CiRecord['junit'] = { 'tv-web': 'read', android: 'read', ios: 'read' };
    for (const platform of ['tv-web', 'android', 'ios'] as const) {
      const job = jobs.find(
        (j) => j.name === { 'tv-web': JOBS.web, android: JOBS.android, ios: JOBS.ios }[platform],
      )!;
      if (job.ran_in_attempt !== n) {
        junit[platform] = 'carried';
        continue;
      }
      if (job.completed_at === null) {
        junit[platform] = 'missing';
        continue;
      }
      suite(platform).forEach((name, i) => {
        const fault = faults.find(
          (f) => f.platform === platform && (f.test === name || (f.index1 && i === 0)),
        );
        const id = /([A-Z]{2,6})[-_](\d{3})/.exec(name);
        tests.push({
          platform,
          scenario: id ? `${id[1]}-${id[2]}` : null,
          name,
          classname: 'Suite',
          index: i + 1,
          result: fault ? 'failed' : 'passed',
          duration_s: Math.round((platform === 'ios' ? 25 : 8) * (0.8 + rand() * 0.4) * 10) / 10,
          message: fault ? fault.message : null,
        });
      });
    }
    return {
      ...base,
      attempt: n,
      attempt_started_at: new Date(startedAt).toISOString(),
      recorded_at: new Date(startedAt + 3_000_000).toISOString(),
      jobs,
      tests,
      junit,
    };
  };

  for (let d = 0; d < days; d++) {
    const dayStart = start + d * 86_400_000;
    const runsToday = 3 + Math.floor(rand() * 3);
    for (let k = 0; k < runsToday; k++) {
      runId += 1;
      const created = dayStart + (8 + k * 3) * 3_600_000;
      const onMain = k % 2 === 0;
      const pr = onMain ? null : 100 + Math.floor((d * 5 + k) / 3);
      const base = {
        schema: CI_SCHEMA,
        kind: 'ci' as const,
        run_id: runId,
        sha: `demo${runId.toString(16)}`,
        branch: onMain ? 'main' : `feature-${pr}`,
        pr,
        event: onMain ? 'push' : 'pull_request',
        created_at: new Date(created).toISOString(),
        source: 'live' as const,
        problems: [],
        mutation: null,
      };
      const r = rand();
      let faults: Fault[] = [];

      if (r < 0.05)
        faults = [
          {
            platform: 'ios',
            index1: true,
            message:
              'MatchdayUITestCase.swift:223: failed - app ready (app-root, no banner, a match period): not within 20 s. ',
          },
        ];
      else if (r < 0.08)
        faults = [
          {
            platform: 'ios',
            test: 'test_pollOpenHasNoAccessibilityIssues',
            message:
              'Failed to perform accessibility audit: Error Domain=XCTDaemonErrorDomain Code=-56 "Audit failed to complete in time."',
          },
        ];
      else if (r < 0.1)
        faults = [
          {
            job: JOBS.ios,
            message:
              'The job was not acquired by Runner of type hosted even after multiple attempts',
          },
        ];
      else if (r < 0.12)
        faults = [
          {
            job: JOBS.androidUnit,
            message:
              'Could not GET https://repo.maven.apache.org/maven2/org/example/lib/1.0/lib-1.0.pom. Received status code 429 from server: Too Many Requests',
          },
        ];
      else if (r < 0.135)
        faults = [
          {
            platform: 'ios',
            test: testName('ios', 'VOTE-001'),
            message:
              'Http.swift:111: failed: caught error: "POST http://127.0.0.1:5900/up: network error: The request timed out."',
          },
        ];
      if (d === days - 12 && k === 0)
        faults = [
          {
            platform: 'tv-web',
            test: testName('tv-web', 'SYNC-002'),
            message: 'expected 3 feed rows after reconnecting, got 2',
          },
        ];
      ci.push(attempt(created, base, 1, faults, []));
      if (faults.length > 0 && !(d === days - 12 && k === 0)) {
        // Re-run failed jobs: everything else carries over and the re-run passes.
        const carried = Object.values(JOBS).filter(
          (name) =>
            !faults.some(
              (f) =>
                f.job === name ||
                (f.platform &&
                  name.startsWith(
                    f.platform === 'tv-web'
                      ? 'tv-web'
                      : f.platform === 'ios'
                        ? 'iOS UI'
                        : 'Android instrumented',
                  )),
            ),
        );
        ci.push(attempt(created, base, 2, [], carried));
      }
    }
    // The nightly chaos run; the last two nights fail (the alert fires in the demo).
    runId += 1;
    const failing = d >= days - 2;
    const p95 = Math.round(700 + rand() * 300 + (failing ? 1500 : 0));
    const ch003Numbers: Record<string, number> = {
      'attempt_ms.p50': Math.round(p95 / 2),
      'attempt_ms.p95': p95,
      members: 1000,
    };
    chaos.push({
      schema: CHAOS_SCHEMA,
      kind: 'chaos',
      run_id: runId,
      attempt: 1,
      sha: `demo${runId.toString(16)}`,
      branch: 'main',
      pr: null,
      event: 'schedule',
      created_at: new Date(dayStart + 3.6 * 3_600_000).toISOString(),
      attempt_started_at: null,
      recorded_at: new Date(dayStart + 4.3 * 3_600_000).toISOString(),
      source: 'live',
      problems: [],
      job_conclusion: failing ? 'failure' : 'success',
      experiments: [
        'CH-001',
        'CH-002',
        'CH-003',
        'CH-004',
        'CH-005',
        'CH-006',
        'CH-007',
        'CH-101',
        'CH-102',
        'CH-103',
        'CH-104',
        'CH-105',
        'CH-106',
      ].map((id) => ({
        id,
        verdict: failing && id === 'CH-003' ? ('fail' as const) : ('pass' as const),
        passed: failing && id === 'CH-003' ? 0 : 1,
        iterations: 1,
        numbers: id === 'CH-003' ? ch003Numbers : {},
        failures:
          failing && id === 'CH-003'
            ? [
                `iteration 1: expect(received).toBeLessThanOrEqual(expected) Expected: <= 2000 Received: ${p95}`,
              ]
            : [],
      })),
      ch003_p95_ms: p95,
    });
  }
  // One iOS mutation run, caught.
  runId += 1;
  const created = start + (days - 3) * 86_400_000 + 14 * 3_600_000;
  ci.push({
    ...attempt(
      created,
      {
        schema: CI_SCHEMA,
        kind: 'ci',
        run_id: runId,
        sha: 'demomutation',
        branch: 'main',
        pr: null,
        event: 'workflow_dispatch',
        created_at: new Date(created).toISOString(),
        source: 'live',
        problems: [],
        mutation: 'f',
      },
      1,
      [
        {
          platform: 'ios',
          test: testName('ios', 'VOTE-003', 'a'),
          message: 'I1: ad-overlay with poll-panel',
        },
      ],
      [],
    ),
  });
  return { ci, chaos, rollups: [], problems: [] };
}
