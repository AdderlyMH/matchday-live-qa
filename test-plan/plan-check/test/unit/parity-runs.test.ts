/**
 * Migration parity runs (phase 7, FORMAT.md "Parity runs") and planned
 * platforms. A scenario that lists `parity_flags: [overlay.v2]` may also run
 * with that flag on; the run's name ends with " [overlay.v2]" (web) or
 * "__overlay_v2" (Android, iOS). Such a run counts for the same scenario
 * (never as missing, never as a second scenario): the cell passes only when
 * the default runs and the parity runs passed, and parity runs alone are not
 * an implementation. `planned: { android: 7B }` keeps a listed platform
 * planned for a later phase while the platform is active.
 */
import path from 'node:path';
import { runPlanCheck } from '../../src/plan-check';
import { parityRunOf, variantOf } from '../../src/scenario-id';
import type { PlanCheckResult, Platform } from '../../src/types';

const FIXTURES = path.join(__dirname, '..', 'fixtures');

function check(situation: string, activePlatforms: Platform[] = ['tv-web', 'android', 'ios']) {
  return runPlanCheck({
    root: path.join(FIXTURES, 'repo'),
    scenariosDir: path.join(FIXTURES, 'parity', 'scenarios'),
    reportsDir: path.join(FIXTURES, 'junit-reports', situation),
    today: '2026-12-18',
    activePlatforms,
  });
}

function cell(result: PlanCheckResult, id: string, platform: Platform) {
  const row = result.rows.find((r) => r.id === id);
  if (!row) throw new Error(`no row ${id}`);
  return row.cells[platform];
}

const problems = (result: PlanCheckResult, level: 'error' | 'warning') =>
  result.problems.filter((p) => p.level === level).map((p) => `${p.code}: ${p.message}`);

describe('parity run names', () => {
  test.each([
    ['VOTE-001: votes once [overlay.v2]', 'tv-web', 'overlay.v2', 'VOTE-001: votes once'],
    ['VOTE-003: opens [a] [overlay.v2]', 'tv-web', 'overlay.v2', 'VOTE-003: opens [a]'],
    ['VOTE-003: opens [a]', 'tv-web', null, 'VOTE-003: opens [a]'],
    ['VOTE-001: votes [kill_switch.on]', 'tv-web', 'kill_switch.on', 'VOTE-001: votes'],
    ['VOTE_001_votesOnce__overlay_v2', 'android', 'overlay.v2', 'VOTE_001_votesOnce'],
    ['test_VOTE_003_opens__a__overlay_v2', 'ios', 'overlay.v2', 'test_VOTE_003_opens__a'],
    ['VOTE_003_opens__a', 'android', null, 'VOTE_003_opens__a'],
  ] as const)('%s on %s: flag %s, base %s', (name, platform, flag, base) => {
    expect(parityRunOf(name, platform, ['overlay.v2', 'kill_switch.on'])).toEqual({ flag, base });
  });

  test('Android and iOS suffixes are only read for flags the scenario lists', () => {
    expect(parityRunOf('VOTE_001_votesOnce__overlay_v2', 'android', [])).toEqual({
      flag: null,
      base: 'VOTE_001_votesOnce__overlay_v2',
    });
  });

  test('the arrival variant is read from the name without its parity suffix', () => {
    expect(variantOf('VOTE-003: opens [b] [overlay.v2]', 'tv-web', ['overlay.v2'])).toBe('b');
    expect(variantOf('VOTE_003_opens__a__overlay_v2', 'android', ['overlay.v2'])).toBe('a');
  });
});

describe('plan-check with parity runs and planned platforms', () => {
  test('R-07: all green: default and overlay.v2 runs pass, nothing missing or duplicated, PARITY-001 planned on android and ios', () => {
    const result = check('parity-green');
    expect(result.problems).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(cell(result, 'VOTE-001', 'tv-web')).toEqual({
      status: 'passed',
      detail: '1 test; overlay.v2 run passed',
      tests: ['VOTE-001: a member votes once', 'VOTE-001: a member votes once [overlay.v2]'],
    });
    expect(cell(result, 'VOTE-003', 'tv-web')).toMatchObject({
      status: 'passed',
      detail: '[a] and [b] passed; overlay.v2 runs passed',
    });
    // Android has no parity runs yet (phase 7B): the default runs alone still pass.
    expect(cell(result, 'VOTE-001', 'android')).toMatchObject({
      status: 'passed',
      detail: '1 test',
    });
    expect(cell(result, 'PARITY-001', 'tv-web').status).toBe('passed');
    for (const platform of ['android', 'ios'] as const) {
      expect(cell(result, 'PARITY-001', platform)).toEqual({
        status: 'planned',
        detail: 'planned for phase 7B (PARITY-001.yaml)',
        tests: [],
      });
    }
  });

  test('a failed parity run fails the cell and says which', () => {
    const result = check('parity-failed');
    expect(cell(result, 'VOTE-001', 'tv-web')).toMatchObject({
      status: 'failed',
      detail: '1 test; overlay.v2 run failed',
    });
    expect(cell(result, 'VOTE-003', 'tv-web')).toMatchObject({
      status: 'failed',
      detail: '[a] and [b] passed; overlay.v2 [b] failed',
    });
  });

  test('parity runs alone are not an implementation: the P0 is missing', () => {
    const result = check('parity-only');
    expect(cell(result, 'VOTE-001', 'tv-web')).toMatchObject({
      status: 'missing',
      detail: 'no test (only overlay.v2 runs; the default run is required)',
    });
    expect(result.exitCode).toBe(1);
    expect(problems(result, 'error')).toContain(
      'p0-missing: P0 scenario VOTE-001 has no test on tv-web',
    );
  });

  test('a parity run for a flag the scenario does not list, an incomplete set, and a test on a planned platform are warnings', () => {
    const result = check('parity-incomplete');
    expect(result.exitCode).toBe(0);
    expect(cell(result, 'VOTE-003', 'tv-web')).toMatchObject({
      status: 'passed',
      detail: '[a] and [b] passed; overlay.v2 run passed',
    });
    expect(problems(result, 'warning')).toEqual([
      'planned-platform-has-test: PARITY-001 is planned on android for phase 7B, but PARITY_001_flagFlips exists: remove android from planned in PARITY-001.yaml to count it',
      'unlisted-parity-flag: tv-web test "VOTE-003: poll opens [a] [polls.enabled]" runs VOTE-003 with polls.enabled, which VOTE-003.yaml does not list in parity_flags; it is not counted',
      'parity-run-incomplete: tv-web: VOTE-003 has overlay.v2 runs, but "VOTE-003: poll opens [b]" has none ("VOTE-003: poll opens [b] [overlay.v2]")',
    ]);
    // Android's parity run of VOTE-001 is read (overlay.v2 is listed) and counted.
    expect(cell(result, 'VOTE-001', 'android')).toMatchObject({
      status: 'passed',
      detail: '1 test; overlay.v2 run passed',
    });
  });
});

describe('parity_platforms: where the parity runs are required (phase 7B)', () => {
  const checkPlatforms = (situation: string) =>
    runPlanCheck({
      root: path.join(FIXTURES, 'repo'),
      scenariosDir: path.join(FIXTURES, 'parity-platforms', 'scenarios'),
      reportsDir: path.join(FIXTURES, 'junit-reports', situation),
      today: '2026-12-18',
      activePlatforms: ['tv-web', 'android'],
    });

  test('R-07: android runs the listed scenarios twice, PARITY-001 runs once on tv-web: nothing missing or duplicated', () => {
    const result = checkPlatforms('parity-mobile-green');
    expect(result.problems).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(cell(result, 'VOTE-003', 'android')).toMatchObject({
      status: 'passed',
      detail: '[a] and [b] passed; overlay.v2 runs passed',
    });
    expect(cell(result, 'PARITY-001', 'android')).toEqual({
      status: 'passed',
      detail: '1 test; overlay.v2 run passed',
      tests: ['PARITY_001_flagFlips', 'PARITY_001_flagFlips__overlay_v2'],
    });
    expect(cell(result, 'PARITY-001', 'tv-web')).toMatchObject({
      status: 'passed',
      detail: '1 test',
    });
  });

  test('R-07: a listed platform without its parity runs is incomplete (a P0 is missing), a run on an unlisted platform is a warning and not counted', () => {
    const result = checkPlatforms('parity-mobile-missing');
    expect(cell(result, 'VOTE-003', 'android')).toMatchObject({
      status: 'missing',
      detail: '[a] and [b] passed; overlay.v2 runs missing (parity_platforms lists android)',
    });
    expect(result.exitCode).toBe(1);
    expect(problems(result, 'error')).toEqual([
      'p0-missing: P0 scenario VOTE-003 has no complete test on android: [a] and [b] passed; overlay.v2 runs missing (parity_platforms lists android)',
    ]);
    expect(problems(result, 'warning')).toEqual([
      'parity-platform-not-listed: tv-web test "PARITY-001: the overlay flag flips [overlay.v2]" runs PARITY-001 with overlay.v2 on tv-web, which PARITY-001.yaml does not list in parity_platforms; it is not counted',
    ]);
    expect(cell(result, 'PARITY-001', 'tv-web')).toMatchObject({
      status: 'passed',
      detail: '1 test',
    });
  });
});
