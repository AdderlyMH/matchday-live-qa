import path from 'node:path';
import { EVENT_TYPES } from '../../../../live-sim/src/domain/events';
import { runPlanCheck } from '../../src/plan-check';
import { KNOWN_EVENT_TYPES } from '../../src/validate';

const ROOT = path.join(__dirname, '..', '..', '..', '..');

describe('the real repo', () => {
  const result = runPlanCheck({
    root: ROOT,
    validateOnly: true,
    today: new Date().toISOString().slice(0, 10),
  });

  test('plan-check --validate-only passes with no errors and no warnings (a broken scenario file fails here)', () => {
    expect(result.problems).toEqual([]);
    expect(result.exitCode).toBe(0);
  });

  test('the shared plan is the agreed set of scenarios: id, priority, platforms and risks', () => {
    expect(
      result.rows.map((r) => [r.id, r.priority, r.platforms.join(' '), r.risks.join(' ')]),
    ).toEqual([
      ['AXE-001', 'P1', 'tv-web', 'R-11'],
      ['FLAG-001', 'P0', 'tv-web android ios', 'R-06'],
      ['FOCUS-001', 'P0', 'tv-web android ios', 'R-11'],
      ['SYNC-001', 'P0', 'tv-web android ios', 'R-02'],
      ['SYNC-002', 'P0', 'tv-web android ios', 'R-03 R-04'],
      ['SYNC-003', 'P1', 'tv-web android ios', 'R-04'],
      ['VOTE-001', 'P0', 'tv-web android ios', 'R-03'],
      ['VOTE-002', 'P0', 'tv-web android ios', 'R-03'],
      ['VOTE-003', 'P0', 'tv-web android ios', 'R-01 R-04'],
      ['VOTE-004', 'P1', 'tv-web android ios', 'R-13'],
      ['VOTE-005', 'P0', 'tv-web android ios', 'R-01'],
    ]);
    expect(result.rows.filter((r) => r.orderBoth).map((r) => r.id)).toEqual(['VOTE-003']);
  });

  test('only tv-web is active in phase 2: its cells are pending, android and ios planned', () => {
    expect(result.activePlatforms).toEqual(['tv-web']);
    const vote003 = result.rows.find((r) => r.id === 'VOTE-003')!;
    expect([
      vote003.cells['tv-web'].status,
      vote003.cells.android.status,
      vote003.cells.ios.status,
    ]).toEqual(['pending', 'planned', 'planned']);
  });

  test("plan-check knows exactly live-sim's event types (no drift)", () => {
    expect([...KNOWN_EVENT_TYPES].sort()).toEqual([...EVENT_TYPES].sort());
  });
});
