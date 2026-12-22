import { daysBetween, percentile, ratio, spread } from '../../src/stats';

describe('percentile (nearest rank)', () => {
  test('the textbook example: 15, 20, 35, 40, 50', () => {
    const values = [50, 15, 40, 20, 35];
    expect(percentile(values, 5)).toBe(15);
    expect(percentile(values, 30)).toBe(20);
    expect(percentile(values, 50)).toBe(35);
    expect(percentile(values, 95)).toBe(50);
    expect(percentile(values, 100)).toBe(50);
  });

  test('p95 of 20 values is the 19th, of 21 values the 20th', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(twenty, 95)).toBe(19);
    expect(percentile([...twenty, 21], 95)).toBe(20);
  });

  test('empty and one value', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([7], 0)).toBe(7);
    expect(spread([])).toEqual({ n: 0, p50: null, p95: null });
    expect(spread([3, 1, 2])).toEqual({ n: 3, p50: 2, p95: 3 });
  });
});

test('ratio and daysBetween', () => {
  expect(ratio(1, 4)).toBe(0.25);
  expect(ratio(1, 0)).toBeNull();
  expect(daysBetween('2026-12-01T00:00:00Z', '2026-12-08T23:59:00Z')).toBe(7);
});
