import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildChaosRecord, flattenNumbers } from '../../src/chaos-record';
import { chaosRecordSchema } from '../../src/types';

const summary: unknown = JSON.parse(
  readFileSync(join(__dirname, '..', 'fixtures', 'chaos-summary.json'), 'utf8'),
);

const meta = {
  run_id: 7001,
  attempt: 1,
  sha: 'def456',
  branch: 'main',
  pr: null,
  event: 'schedule',
  created_at: '2026-12-20T03:37:00Z',
  attempt_started_at: '2026-12-20T03:37:10Z',
};

describe('buildChaosRecord (chaos/reports/summary.json)', () => {
  test('one row per experiment, its failures, and CH-003 p95 from the worst iteration', () => {
    const record = buildChaosRecord({
      meta,
      summary,
      jobConclusion: 'failure',
      source: 'live',
      now: new Date('2026-12-20T04:20:00Z'),
      problems: [],
    });
    expect(chaosRecordSchema.parse(record)).toEqual(record);
    expect(record.experiments.map((e) => [e.id, e.verdict, e.passed, e.iterations])).toEqual([
      ['CH-003', 'flaky', 1, 2],
      ['CH-102', 'pass', 5, 1],
      ['CH-104', 'pass', 5, 1],
    ]);
    expect(record.ch003_p95_ms).toBe(2310);
    expect(record.experiments[0]?.failures).toEqual([
      'iteration 2: expect(received).toBeLessThanOrEqual(expected) Expected: <= 2000 Received: 2310',
    ]);
    expect(record.experiments[0]?.numbers).toMatchObject({ 'attempt_ms.p95': 2310, wall_ms: 6230 });
    expect(record.experiments[1]?.numbers).toEqual({
      join_to_first_snapshot_ms: expect.any(Number),
      advance_to_poll_visible_ms: expect.any(Number),
      event_frames: expect.any(Number),
      feed_items: expect.any(Number),
    });
  });

  test('no summary (the run failed before writing one): the job conclusion and a problem', () => {
    const record = buildChaosRecord({
      meta,
      summary: undefined,
      jobConclusion: 'failure',
      source: 'backfill',
      now: new Date('2026-12-20T04:20:00Z'),
      problems: ['chaos-reports artifact expired'],
    });
    expect(record.experiments).toEqual([]);
    expect(record.ch003_p95_ms).toBeNull();
    expect(record.problems).toEqual(['chaos-reports artifact expired', 'no chaos summary to read']);
  });

  test("a summary that is not the runner's format is a problem, not a crash", () => {
    const record = buildChaosRecord({
      meta,
      summary: { not: 'an array' },
      jobConclusion: 'success',
      source: 'live',
      now: new Date('2026-12-20T04:20:00Z'),
      problems: [],
    });
    expect(record.experiments).toEqual([]);
    expect(record.problems[0]).toMatch(/^chaos summary unreadable/);
  });
});

describe('flattenNumbers', () => {
  test('scalars and nested numbers as dotted keys, booleans and strings dropped, at most 20', () => {
    expect(
      flattenNumbers({ a: 1, b: { c: 2, d: { e: 3 } }, s: 'x', t: true, n: null, arr: [1] }),
    ).toEqual({
      a: 1,
      'b.c': 2,
      'b.d.e': 3,
    });
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(flattenNumbers(many))).toHaveLength(20);
  });
});
