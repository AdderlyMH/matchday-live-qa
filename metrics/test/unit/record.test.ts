import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApiJob, RecordInput } from '../../src/record';
import { buildCiRecord, logExcerpt, platformOfJob } from '../../src/record';
import { ciRecordSchema } from '../../src/types';

const IOS_JOB =
  'iOS UI tests (XCUITest on the simulator against live-sim, vote-service and net-switch)';
const WEB_JOB = 'tv-web end to end (Puppeteer against the Compose stack)';
const ANDROID_JOB = 'Android instrumented tests (emulator against the Compose stack)';

const iosXml = readFileSync(
  join(__dirname, '..', 'fixtures', 'junit', 'ios-first-run.xml'),
  'utf8',
);

function job(partial: Partial<ApiJob> & { name: string }): ApiJob {
  return {
    id: Math.abs([...partial.name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)),
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-12-17T10:00:00Z',
    completed_at: '2026-12-17T10:05:30Z',
    run_attempt: 1,
    steps: [
      {
        name: 'Set up job',
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-17T10:00:00Z',
        completed_at: '2026-12-17T10:00:05Z',
      },
    ],
    ...partial,
  };
}

function input(partial: Partial<RecordInput> = {}): RecordInput {
  return {
    meta: {
      run_id: 900,
      attempt: 1,
      sha: 'abc123',
      branch: 'phase-4c-ios-e2e',
      pr: 14,
      event: 'pull_request',
      created_at: '2026-12-17T09:59:00Z',
      attempt_started_at: '2026-12-17T09:59:30Z',
      mutation: null,
    },
    jobs: [],
    messages: new Map(),
    junit: {},
    source: 'live',
    now: new Date('2026-12-17T11:00:00Z'),
    problems: [],
    selfJob: 'Record metrics',
    ...partial,
  };
}

describe('platformOfJob', () => {
  test.each([
    [WEB_JOB, 'tv-web'],
    [ANDROID_JOB, 'android'],
    [IOS_JOB, 'ios'],
    ['Android unit tests, lint and debug build (no emulator)', null],
    ['Plan check (scenario x platform matrix from tv-web, android and ios)', null],
  ])('%s', (name, platform) => {
    expect(platformOfJob(name)).toBe(platform);
  });
});

describe('buildCiRecord', () => {
  test('jobs with durations, the failed step and their messages; the record job itself is left out', () => {
    const failing = job({
      name: IOS_JOB,
      conclusion: 'failure',
      steps: [
        {
          name: 'Install',
          status: 'completed',
          conclusion: 'success',
          started_at: '2026-12-17T10:00:00Z',
          completed_at: '2026-12-17T10:01:00Z',
        },
        {
          name: 'UI tests on the simulator (shared scenarios and R-11 audits)',
          status: 'completed',
          conclusion: 'failure',
          started_at: '2026-12-17T10:01:00Z',
          completed_at: '2026-12-17T10:04:00Z',
        },
        {
          name: 'Migration parity on iOS (overlay v1 against v2)',
          status: 'completed',
          conclusion: 'success',
          started_at: null,
          completed_at: null,
        },
      ],
    });
    const record = buildCiRecord(
      input({
        jobs: [
          failing,
          job({
            name: 'Record metrics (this run attempt, never fails the run)',
            status: 'in_progress',
            conclusion: null,
          }),
        ],
        messages: new Map([
          [
            failing.id,
            [
              'Process completed with exit code 65.',
              'Process completed with exit code 65.',
              'token ghp_abcdefghijklmnopqrstuvwxyz0123',
            ],
          ],
        ]),
        junit: { ios: [{ name: 'MatchdayLiveUITests.xml', xml: iosXml }] },
      }),
    );
    expect(ciRecordSchema.parse(record)).toEqual(record);
    expect(record.jobs).toHaveLength(1);
    expect(record.jobs[0]).toMatchObject({
      name: IOS_JOB,
      conclusion: 'failure',
      ran_in_attempt: 1,
      duration_s: 330,
      failed_step: 'UI tests on the simulator (shared scenarios and R-11 audits)',
      // The generic exit-code line is dropped when a more specific message is there.
      messages: ['token [redacted]'],
    });
    expect(record.jobs[0]?.steps.map((s) => s.duration_s)).toEqual([60, 180, null]);
    expect(record.junit).toEqual({ 'tv-web': 'missing', android: 'missing', ios: 'read' });
    expect(record.tests).toHaveLength(16);
    expect(record.recorded_at).toBe('2026-12-17T11:00:00.000Z');
  });

  test('"re-run failed jobs": a job carried over from attempt 1 keeps its conclusion, and its stale JUnit is not read', () => {
    const record = buildCiRecord(
      input({
        meta: { ...input().meta, attempt: 2 },
        jobs: [job({ name: WEB_JOB, run_attempt: 1 }), job({ name: IOS_JOB, run_attempt: 2 })],
        junit: {
          'tv-web': [
            { name: 'e2e.xml', xml: '<testsuite><testcase name="VOTE-001: x"/></testsuite>' },
          ],
          ios: [{ name: 'MatchdayLiveUITests.xml', xml: iosXml }],
        },
      }),
    );
    expect(record.junit['tv-web']).toBe('carried');
    expect(record.tests.every((t) => t.platform === 'ios')).toBe(true);
    expect(record.jobs.map((j) => j.ran_in_attempt)).toEqual([1, 2]);
  });

  test('a job with no run_attempt is taken as run in this attempt', () => {
    const noAttempt = job({ name: WEB_JOB });
    delete noAttempt.run_attempt;
    const record = buildCiRecord(
      input({ meta: { ...input().meta, attempt: 3 }, jobs: [noAttempt] }),
    );
    expect(record.jobs[0]?.ran_in_attempt).toBe(3);
  });

  test('unreadable XML is reported, the rest still read; files are read in name order with one index', () => {
    const record = buildCiRecord(
      input({
        junit: {
          android: [
            { name: 'b.xml', xml: '<testsuite><testcase name="VOTE_002_b"/></testsuite>' },
            { name: 'a.xml', xml: '<testsuite><testcase name="VOTE_001_a"/></testsuite>' },
          ],
          'tv-web': [{ name: 'e2e.xml', xml: '<testsuites><testsuite>' }],
        },
      }),
    );
    expect(record.tests.map((t) => [t.name, t.index])).toEqual([
      ['VOTE_001_a', 1],
      ['VOTE_002_b', 2],
    ]);
    expect(record.junit['tv-web']).toBe('unreadable');
    expect(record.problems).toEqual([
      expect.stringMatching(/^tv-web e2e.xml: not valid JUnit XML/),
    ]);
  });

  test('a job that never got a runner: no steps, no duration, the annotation is its message', () => {
    const notAcquired = job({
      name: IOS_JOB,
      conclusion: 'failure',
      started_at: '2026-12-17T10:00:00Z',
      completed_at: null,
      steps: [],
    });
    const record = buildCiRecord(
      input({
        jobs: [notAcquired],
        messages: new Map([
          [
            notAcquired.id,
            ['The job was not acquired by Runner of type hosted even after multiple attempts'],
          ],
        ]),
      }),
    );
    expect(record.jobs[0]).toMatchObject({ duration_s: null, failed_step: null, steps: [] });
    expect(record.jobs[0]?.messages[0]).toMatch(/not acquired/);
  });

  // Run 51179462750: attempts 2 and 4 to 9 waited 15 minutes for a macOS runner and were cancelled.
  // The artifact has a fixed name, so what the record job downloads is the last attempt's that ran.
  test.each(['cancelled', 'failure', 'skipped'])(
    'a job that never started (%s, no steps) does not repeat the results of the attempt before',
    (conclusion) => {
      const record = buildCiRecord(
        input({
          meta: { ...input().meta, attempt: 2 },
          jobs: [job({ name: IOS_JOB, run_attempt: 2, conclusion, steps: [] })],
          junit: { ios: [{ name: 'MatchdayLiveUITests.xml', xml: iosXml }] },
        }),
      );
      expect(record.tests).toEqual([]);
      expect(record.junit.ios).toBe('carried');
      expect(record.jobs[0]).toMatchObject({ conclusion, ran_in_attempt: 2 });
    },
  );

  test('a job cancelled after it started keeps the results it uploaded', () => {
    const record = buildCiRecord(
      input({
        meta: { ...input().meta, attempt: 2 },
        jobs: [job({ name: IOS_JOB, run_attempt: 2, conclusion: 'cancelled' })],
        junit: { ios: [{ name: 'MatchdayLiveUITests.xml', xml: iosXml }] },
      }),
    );
    expect(record.junit.ios).toBe('read');
    expect(record.tests.length).toBeGreaterThan(0);
  });

  test('backfill: a missing artifact is "expired"', () => {
    const record = buildCiRecord(input({ source: 'backfill', jobs: [job({ name: IOS_JOB })] }));
    expect(record.junit.ios).toBe('expired');
    expect(record.source).toBe('backfill');
  });
});

describe('logExcerpt: the lines of a failed job log that say why', () => {
  const log = [
    '2026-12-17T10:00:00.1234567Z ##[group]Run ./gradlew test',
    '2026-12-17T10:00:01.0000000Z > Task :core:compileKotlin',
    '2026-12-17T10:00:02.0000000Z Could not GET https://repo.example.test/maven2/x.pom. Received status code 429 from server: Too Many Requests',
    '2026-12-17T10:00:03.0000000Z FAILURE: Build failed with an exception.',
    '2026-12-17T10:00:04.0000000Z BUILD FAILED in 3s',
    '2026-12-17T10:00:05.0000000Z ##[error]Process completed with exit code 1.',
  ].join('\n');

  test('keeps the matching lines without their timestamps, in order', () => {
    expect(logExcerpt(log)).toEqual([
      'Could not GET https://repo.example.test/maven2/x.pom. Received status code 429 from server: Too Many Requests',
      'FAILURE: Build failed with an exception.',
      'BUILD FAILED in 3s',
      '##[error]Process completed with exit code 1.',
    ]);
  });

  test('keeps only the last lines', () => {
    const many = Array.from({ length: 30 }, (_, i) => `error: number ${i}`).join('\n');
    const out = logExcerpt(many, 5);
    expect(out).toHaveLength(5);
    expect(out[4]).toBe('error: number 29');
  });
});
