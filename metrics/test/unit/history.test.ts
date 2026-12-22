import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  hasRecord,
  loadHistory,
  prune,
  recordPath,
  writeRecord,
  writeRollups,
} from '../../src/history';
import { rollupDay } from '../../src/rollup';
import { at, chaos, ci, job, JOB, test as tc } from '../support/build';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'metrics-history-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('records on disk', () => {
  test('one file per run attempt, under its kind and UTC day', () => {
    expect(recordPath(ci({ run_id: 12, attempt: 3, created_at: '2026-12-19T23:59:00Z' }))).toBe(
      'records/ci/2026-12-19/12-3.json',
    );
    expect(recordPath(chaos({ run_id: 5, created_at: '2026-12-20T03:37:00Z' }))).toBe(
      'records/chaos/2026-12-20/5-1.json',
    );
  });

  test('a live record replaces a backfilled one; a backfilled one never replaces a live one', () => {
    expect(writeRecord(dir, ci({ source: 'backfill' }))).toBe('added');
    expect(writeRecord(dir, ci({ source: 'live', tests: [tc('ios', 'test_VOTE_001_x')] }))).toBe(
      'replaced',
    );
    expect(writeRecord(dir, ci({ source: 'backfill' }))).toBe('kept');
    expect(writeRecord(dir, ci({ source: 'live' }))).toBe('replaced');
    const history = loadHistory(dir);
    expect(history.ci).toHaveLength(1);
    expect(history.ci[0]?.source).toBe('live');
    expect(hasRecord(dir, 'ci', 1000, 1)).toEqual({ exists: true, source: 'live' });
    expect(hasRecord(dir, 'ci', 1000, 2)).toEqual({ exists: false, source: null });
  });

  test('loadHistory reads every kind and reports a file it cannot read, without stopping', () => {
    writeRecord(dir, ci());
    writeRecord(dir, chaos());
    mkdirSync(join(dir, 'records', 'ci', '2026-12-18'), { recursive: true });
    writeFileSync(join(dir, 'records', 'ci', '2026-12-18', '1-1.json'), '{"kind":"ci"}');
    writeFileSync(join(dir, 'records', 'ci', '2026-12-18', '2-1.json'), 'not json');
    const history = loadHistory(dir);
    expect(history.ci).toHaveLength(1);
    expect(history.chaos).toHaveLength(1);
    expect(history.problems).toEqual([
      expect.stringMatching(/^records\/ci\/2026-12-18\/1-1\.json: /),
      expect.stringMatching(/^records\/ci\/2026-12-18\/2-1\.json: /),
    ]);
  });

  test('an empty or missing folder is an empty history', () => {
    expect(loadHistory(join(dir, 'nothing'))).toEqual({
      ci: [],
      chaos: [],
      rollups: [],
      problems: [],
    });
  });
});

describe('retention', () => {
  test('raw records for 90 days, rollups for 730 days', () => {
    const now = new Date('2026-12-21T12:00:00Z');
    writeRecord(dir, ci({ run_id: 1, created_at: '2026-09-21T10:00:00Z' })); // 91 days old
    writeRecord(dir, ci({ run_id: 2, created_at: '2026-09-22T10:00:00Z' })); // 90 days old: kept
    writeRecord(dir, chaos({ run_id: 3, created_at: '2026-01-01T03:37:00Z' }));
    mkdirSync(join(dir, 'rollups'), { recursive: true });
    writeFileSync(join(dir, 'rollups', '2024-12-20.json'), '{}');
    writeFileSync(join(dir, 'rollups', '2024-12-21.json'), '{}');
    const removed = prune(dir, now);
    expect(removed.sort()).toEqual([
      'records/chaos/2026-01-01',
      'records/ci/2026-09-21',
      'rollups/2024-12-20.json',
    ]);
    expect(readdirSync(join(dir, 'records', 'ci'))).toEqual(['2026-09-22']);
    expect(existsSync(join(dir, 'rollups', '2024-12-21.json'))).toBe(true);
  });
});

describe('daily rollups', () => {
  test('what a day keeps after its raw records are gone', () => {
    const day = [
      ci({
        run_id: 1,
        created_at: at(18, 9),
        jobs: [
          job(JOB.node, { duration_s: 300 }),
          job(JOB.ios, { duration_s: 1500, conclusion: 'failure' }),
        ],
        tests: [
          tc('ios', 'test_VOTE_001_x', { result: 'failed', message: 'boom', duration_s: 40 }),
        ],
      }),
      ci({
        run_id: 1,
        attempt: 2,
        created_at: at(18, 9),
        jobs: [
          job(JOB.node, { ran_in_attempt: 1 }),
          job(JOB.ios, { ran_in_attempt: 2, duration_s: 1300 }),
        ],
        tests: [tc('ios', 'test_VOTE_001_x', { duration_s: 30 })],
      }),
      ci({ run_id: 2, created_at: at(18, 15), jobs: [job(JOB.node, { duration_s: 320 })] }),
    ];
    const rollup = rollupDay(
      '2026-12-19',
      day,
      [chaos({ created_at: at(18, 3), ch003_p95_ms: 900 })],
      [],
      [],
      new Date(at(20)),
    );
    expect(rollup).toEqual({
      schema: 'matchday.metrics.rollup/1',
      date: '2026-12-19',
      main_runs: 2,
      main_green_first_attempt: 1,
      attempts: 3,
      results: 4,
      flaky: 2,
      failures: { product: 0, test: 0, environment: 0, infra: 0, unlabelled: 1 },
      knock_on: 0,
      debt: 1,
      jobs: {
        [JOB.ios]: { n: 2, p50: 1300, p95: 1500 },
        [JOB.node]: { n: 2, p50: 300, p95: 320 },
      },
      suites: { ios: { n: 2, p50: 30, p95: 40 } },
      ci_wall: { n: 3, p50: 600, p95: 600 },
      chaos: { runs: 1, failed: 0, ch003_p95_ms: 900 },
    });
  });

  test('writeRollups writes one file per day that has raw records', () => {
    writeRecord(dir, ci({ run_id: 1, created_at: at(10) }));
    writeRecord(dir, chaos({ run_id: 2, created_at: at(11, 3) }));
    const written = writeRollups(dir, loadHistory(dir), [], [], new Date(at(20)));
    expect(written).toEqual(['rollups/2026-12-11.json', 'rollups/2026-12-12.json']);
    expect(loadHistory(dir).rollups.map((r) => r.date)).toEqual(['2026-12-11', '2026-12-12']);
  });
});
