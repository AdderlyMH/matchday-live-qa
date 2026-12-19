/** The scenario fields phase 7 adds: parity_flags and planned (FORMAT.md). */
import { stringify } from 'yaml';
import type { PlanContext } from '../../src/context';
import { validateScenarioFiles } from '../../src/validate';

const ctx: PlanContext = {
  riskIds: new Set(['R-06', 'R-07']),
  elementIds: ['ad-overlay', 'poll-panel'],
  liveSimScenarios: new Map([
    ['flags.yaml', { pollIds: ['poll-1'], flags: ['polls.enabled', 'overlay.v2'] }],
    ['no-flags.yaml', { pollIds: ['poll-1'] }],
  ]),
};

function scenario(extra: Record<string, unknown>) {
  return {
    id: 'PARITY-001',
    title: 'The overlay flag flips',
    feature: 'overlay',
    priority: 'P0',
    risks: ['R-07'],
    platforms: ['tv-web', 'android', 'ios'],
    live_sim_scenario: 'flags.yaml',
    steps: [{ at: 't+0ms', event: 'flag_change', expect: ['ad-overlay is visible.'] }],
    ...extra,
  };
}

const run = (extra: Record<string, unknown>) =>
  validateScenarioFiles([{ file: 'PARITY-001.yaml', text: stringify(scenario(extra)) }], ctx);
const errors = (extra: Record<string, unknown>) =>
  run(extra)
    .problems.filter((p) => p.level === 'error')
    .map((p) => p.message);

describe('parity_flags', () => {
  test('R-07: a flag the live-sim scenario declares is accepted and kept on the scenario', () => {
    const result = run({ parity_flags: ['overlay.v2'] });
    expect(result.problems).toEqual([]);
    expect(result.scenarios[0]).toMatchObject({ parityFlags: ['overlay.v2'], planned: {} });
  });

  test('absent: no parity runs', () => {
    expect(run({}).scenarios[0]).toMatchObject({ parityFlags: [] });
  });

  test.each([
    [['overlay.v3'], 'parity_flags[0]: flags.yaml does not declare the flag overlay.v3'],
    [
      ['Overlay'],
      'parity_flags[0]: must be a flag name: dotted lowercase words, for example overlay.v2',
    ],
    [['overlay.v2', 'overlay.v2'], 'parity_flags: overlay.v2 is listed twice'],
    [[], 'parity_flags: list at least one flag, or leave the field out'],
  ])('%j is rejected', (flags, message) => {
    expect(errors({ parity_flags: flags })).toEqual([`PARITY-001.yaml: ${message}`]);
  });

  test('a live-sim scenario that declares no flags cannot have parity flags', () => {
    expect(errors({ live_sim_scenario: 'no-flags.yaml', parity_flags: ['overlay.v2'] })).toEqual([
      'PARITY-001.yaml: parity_flags[0]: no-flags.yaml does not declare the flag overlay.v2',
    ]);
  });
});

describe('planned', () => {
  test('platforms that come in a later phase, with the phase; not in platforms', () => {
    const result = run({ platforms: ['tv-web'], planned: { android: '7B', ios: '7B' } });
    expect(result.problems).toEqual([]);
    expect(result.scenarios[0]).toMatchObject({
      platforms: ['tv-web'],
      planned: { android: '7B', ios: '7B' },
    });
  });

  test.each([
    [{ windows: '9' }, /planned/],
    [{ android: '' }, /planned\.android/],
  ])('%j is rejected', (planned, message) => {
    expect(errors({ platforms: ['tv-web'], planned }).join('\n')).toMatch(message);
  });

  test('a planned platform must not also be listed in platforms (it is either active or planned)', () => {
    expect(errors({ platforms: ['tv-web', 'ios'], planned: { ios: '7B' } })).toEqual([
      'PARITY-001.yaml: planned.ios: ios is in platforms too: a platform is listed or planned, not both',
    ]);
  });
});

describe('parity_platforms', () => {
  test('R-07: platforms of the scenario that run the parity flags are kept on the scenario', () => {
    const result = run({ parity_flags: ['overlay.v2'], parity_platforms: ['android', 'ios'] });
    expect(result.problems).toEqual([]);
    expect(result.scenarios[0]).toMatchObject({ parityPlatforms: ['android', 'ios'] });
  });

  test('absent: parity runs are optional on every platform (as in phase 7A)', () => {
    expect(run({ parity_flags: ['overlay.v2'] }).scenarios[0]).not.toHaveProperty(
      'parityPlatforms',
    );
  });

  test.each([
    [
      { parity_platforms: ['android'] },
      'parity_platforms: needs parity_flags (which flags run on these platforms?)',
    ],
    [
      { parity_flags: ['overlay.v2'], parity_platforms: ['web'] },
      'parity_platforms[0]: Invalid option: expected one of "tv-web"|"android"|"ios"',
    ],
    [
      { parity_flags: ['overlay.v2'], platforms: ['tv-web'], parity_platforms: ['android'] },
      'parity_platforms[0]: android is not in platforms',
    ],
    [
      { parity_flags: ['overlay.v2'], parity_platforms: ['ios', 'ios'] },
      'parity_platforms: ios is listed twice',
    ],
    [
      { parity_flags: ['overlay.v2'], parity_platforms: [] },
      'parity_platforms: list at least one platform, or leave the field out',
    ],
  ])('%j is rejected', (extra, message) => {
    expect(errors(extra)).toEqual([`PARITY-001.yaml: ${message}`]);
  });
});
