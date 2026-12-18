import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EVENT_TYPES } from '../../../../live-sim/src/domain/events';
import { parseConfig } from '../../src/config';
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
      ['PARITY-001', 'P0', 'tv-web android ios', 'R-07 R-06 R-01'],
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

  test('R-07: every scenario that lists tv-web runs with overlay.v2 too; android and ios run the 7B subset twice, PARITY-001 included', () => {
    for (const row of result.rows.filter(
      (r) => r.platforms.includes('tv-web') && r.id !== 'PARITY-001',
    )) {
      expect([row.id, row.parityFlags]).toEqual([row.id, ['overlay.v2']]);
    }
    const mobileSubset = result.rows
      .filter((r) => r.parityPlatforms?.includes('android') && r.parityPlatforms.includes('ios'))
      .map((r) => r.id);
    expect(mobileSubset).toEqual(['FLAG-001', 'FOCUS-001', 'PARITY-001', 'VOTE-003', 'VOTE-005']);
    const parity = result.rows.find((r) => r.id === 'PARITY-001');
    expect(parity?.planned).toEqual({});
    expect(parity?.parityFlags).toEqual(['overlay.v2']);
    expect(parity?.parityPlatforms).toEqual(['android', 'ios']);
  });

  // Reads the committed config instead of hard-coding it, so turning a platform on
  // (android in phase 3C, ios in phase 4) needs no change here.
  test('the active platforms come from the committed config: their cells are pending, the others planned', () => {
    const file = path.join(ROOT, 'test-plan', 'plan-check.config.yaml');
    const active = parseConfig(readFileSync(file, 'utf8'), file).config!.active_platforms;
    expect(result.activePlatforms).toEqual(active);
    expect(active).toContain('tv-web');
    const vote003 = result.rows.find((r) => r.id === 'VOTE-003')!;
    for (const platform of ['tv-web', 'android', 'ios'] as const) {
      expect([platform, vote003.cells[platform].status]).toEqual([
        platform,
        active.includes(platform) ? 'pending' : 'planned',
      ]);
    }
  });

  test("plan-check knows exactly live-sim's event types (no drift)", () => {
    expect([...KNOWN_EVENT_TYPES].sort()).toEqual([...EVENT_TYPES].sort());
  });
});
