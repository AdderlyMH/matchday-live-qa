/**
 * The device clock skew patch, on a stand-in for a page's global scope. The
 * same function runs in real Chrome in CH-100 (the probe), which proves it
 * runs before tv-web's scripts and that the app's world sees the skew.
 */
import { installClockSkew, measuredSkew } from '../src/browser/clock-skew';
import type { PageClockReading } from '../src/browser/clock-skew';

const FIVE_MIN = 5 * 60_000;

function fakeScope(readyState = 'loading', scripts = 0) {
  const performance = { timeOrigin: Date.now() - 1_000, now: () => 1_000 };
  return {
    Date,
    performance,
    document: { readyState, scripts: { length: scripts } },
  } as unknown as typeof globalThis & {
    __clockSkew?: { offsetMs: number; readyState: string; scriptsBefore: number };
  };
}

describe('installClockSkew', () => {
  test.each([
    ['+5 min', FIVE_MIN],
    ['-5 min', -FIVE_MIN],
    ['+1 h', 3_600_000],
  ])('%s: every wall-clock reading is off by the offset', (_name, offset) => {
    const scope = fakeScope();
    installClockSkew(offset, scope);
    const before = Date.now();
    const readings = {
      now: scope.Date.now(),
      newDate: new scope.Date().getTime(),
      timeOrigin: scope.performance.timeOrigin + scope.performance.now(),
    };
    const after = Date.now();
    for (const value of Object.values(readings)) {
      expect(value).toBeGreaterThanOrEqual(before + offset - 5);
      expect(value).toBeLessThanOrEqual(after + offset + 5);
    }
    // Date() as a function: a date string, whole seconds.
    const parsed = Date.parse((scope.Date as unknown as () => string)());
    expect(parsed).toBeGreaterThanOrEqual(before + offset - 1_000);
    expect(parsed).toBeLessThanOrEqual(after + offset + 1_000);
  });

  test('only "now" moves: dates from a value, parse and UTC are unchanged, and instanceof still works', () => {
    const scope = fakeScope();
    installClockSkew(FIVE_MIN, scope);
    expect(new scope.Date(0).getTime()).toBe(0);
    expect(new scope.Date(2026, 11, 18).getTime()).toBe(new Date(2026, 11, 18).getTime());
    expect(scope.Date.parse('2026-12-18T00:00:00Z')).toBe(Date.parse('2026-12-18T00:00:00Z'));
    expect(scope.Date.UTC(2026, 11, 18)).toBe(Date.UTC(2026, 11, 18));
    expect(new scope.Date()).toBeInstanceOf(Date);
    // The monotonic clock is not a wall clock: it is left alone.
    expect(scope.performance.now()).toBe(1_000);
  });

  test('records the probe: the offset, and that no script had run yet', () => {
    const scope = fakeScope('loading', 0);
    installClockSkew(-FIVE_MIN, scope);
    expect(scope.__clockSkew).toEqual({
      offsetMs: -FIVE_MIN,
      readyState: 'loading',
      scriptsBefore: 0,
    });
  });

  test('a second install in the same document changes nothing', () => {
    const scope = fakeScope();
    installClockSkew(FIVE_MIN, scope);
    const patched = scope.Date;
    installClockSkew(3_600_000, scope);
    expect(scope.Date).toBe(patched);
    expect(scope.__clockSkew?.offsetMs).toBe(FIVE_MIN);
  });

  test('works without a document or performance (a worker-like scope)', () => {
    const scope = { Date } as unknown as typeof globalThis & {
      __clockSkew?: { readyState: string };
    };
    installClockSkew(FIVE_MIN, scope);
    expect(scope.Date.now()).toBeGreaterThanOrEqual(Date.now() + FIVE_MIN - 5);
    expect(scope.__clockSkew?.readyState).toBe('no-document');
  });
});

describe('measuredSkew', () => {
  const reading = (offset: number, overrides: Partial<PageClockReading> = {}): PageClockReading => {
    const now = 1_797_000_000_000;
    return {
      nodeBefore: now,
      nodeAfter: now + 10,
      dateNow: now + 5 + offset,
      newDate: now + 5 + offset,
      dateString: new Date(now + offset).toString(),
      timeOriginPlusNow: now + 6 + offset,
      probe: null,
      ...overrides,
    };
  };

  test('returns the offset each source shows when all agree', () => {
    const measured = measuredSkew(reading(FIVE_MIN), FIVE_MIN, 500);
    expect(measured.dateNow).toBe(FIVE_MIN);
    expect(Object.keys(measured)).toEqual([
      'dateNow',
      'newDate',
      'dateString',
      'timeOriginPlusNow',
    ]);
  });

  test('names the source that does not show the skew', () => {
    expect(() =>
      measuredSkew(reading(FIVE_MIN, { timeOriginPlusNow: 1_797_000_000_005 }), FIVE_MIN, 500),
    ).toThrow(/timeOriginPlusNow reads 1797000000005, outside/);
  });
});
