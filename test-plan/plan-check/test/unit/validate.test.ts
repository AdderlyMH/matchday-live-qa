import { stringify } from 'yaml';
import { readElementIds, readRiskIds } from '../../src/context';
import type { PlanContext } from '../../src/context';
import { findUnknownElementIds, validateScenarioFiles } from '../../src/validate';
import type { Problem } from '../../src/types';

const ctx: PlanContext = {
  riskIds: new Set(['R-01', 'R-03', 'R-04', 'R-11']),
  elementIds: [
    'ad-overlay',
    'poll-panel',
    'poll-option--<option id>',
    'feed-item--<event id>',
    'announcer',
    'feed-list',
  ],
  liveSimScenarios: new Map([['fixture-match.yaml', { pollIds: ['poll-1', 'poll-half-time'] }]]),
};

function base(): Record<string, unknown> {
  return {
    id: 'VOTE-001',
    title: 'A member votes once',
    feature: 'vote',
    priority: 'P0',
    risks: ['R-03'],
    platforms: ['tv-web', 'android', 'ios'],
    live_sim_scenario: 'fixture-match.yaml',
    preconditions: ['Flag polls.enabled is on.'],
    steps: [
      {
        at: 't+0ms',
        event: 'poll_open',
        payload: { poll_id: 'poll-1' },
        expect: ['poll-panel is visible.'],
      },
      {
        at: 't+2000ms',
        action: { vote: 'option-b' },
        expect: ['vote-service has one vote for poll-1.'],
      },
    ],
    notes: 'Why it exists.',
  };
}

function run(data: unknown, file = 'VOTE-001.yaml') {
  return validateScenarioFiles(
    [{ file, text: typeof data === 'string' ? data : stringify(data) }],
    ctx,
  );
}

function errors(problems: Problem[]) {
  return problems.filter((p) => p.level === 'error').map((p) => p.message);
}

function withStep(step: Record<string, unknown>, index = 1) {
  const data = base();
  const steps = [...(data.steps as Record<string, unknown>[])];
  steps[index] = step;
  return { ...data, steps };
}

describe('validateScenarioFiles: a valid file', () => {
  test('parses with no problems', () => {
    const { scenarios, problems } = run(base());
    expect(problems).toEqual([]);
    expect(scenarios).toEqual([
      expect.objectContaining({
        id: 'VOTE-001',
        priority: 'P0',
        platforms: ['tv-web', 'android', 'ios'],
        orderBoth: false,
        file: 'VOTE-001.yaml',
      }),
    ]);
  });

  test('a step with order: both marks the scenario as needing both arrival orders', () => {
    const { scenarios, problems } = run(
      withStep({
        at: 't+0ms',
        event: 'ad_break_end',
        order: 'both',
        expect: ['ad-overlay is not visible.'],
      }),
    );
    expect(problems).toEqual([]);
    expect(scenarios[0]?.orderBoth).toBe(true);
  });

  test('t-<n>ms is accepted for leading steps (state before the show starts)', () => {
    const data = base();
    const steps = [
      { at: 't-1000ms', action: 'launch', expect: ['feed-list is empty.'] },
      ...(data.steps as unknown[]),
    ];
    expect(run({ ...data, steps }).problems).toEqual([]);
  });

  test.each([
    ['launch'],
    ['disconnect'],
    ['reconnect'],
    ['background'],
    ['foreground'],
    ['hold_vote_requests'],
    ['release_vote_requests'],
    [{ press: 'DOWN' }],
    [{ press: 'BACK' }],
    [{ vote: 'option-c' }],
    [{ control: 'fail_next' }],
    [{ control: 'inject_disconnect' }],
    [{ control: 'inject_duplicate' }],
  ])('action %p is known', (action) => {
    expect(run(withStep({ at: 't+2000ms', action, expect: ['ok'] })).problems).toEqual([]);
  });
});

describe('validateScenarioFiles: errors name the file and the field', () => {
  test.each([
    ['id format', { id: 'VOTE-3' }, 'VOTE-001.yaml: id:'],
    ['id with digits in the prefix', { id: 'A11Y-001' }, 'VOTE-001.yaml: id:'],
    ['seven-letter prefix', { id: 'ABCDEFG-001' }, 'VOTE-001.yaml: id:'],
    ['priority', { priority: 'P3' }, 'VOTE-001.yaml: priority:'],
    ['unknown risk', { risks: ['R-99'] }, 'VOTE-001.yaml: risks[0]: unknown risk R-99'],
    ['no risks', { risks: [] }, 'VOTE-001.yaml: risks:'],
    ['unknown platform', { platforms: ['tv-web', 'web'] }, 'VOTE-001.yaml: platforms[1]:'],
    [
      'duplicate platform',
      { platforms: ['tv-web', 'tv-web'] },
      'VOTE-001.yaml: platforms: tv-web is listed twice',
    ],
    [
      'missing live-sim scenario',
      { live_sim_scenario: 'nope.yaml' },
      'VOTE-001.yaml: live_sim_scenario: live-sim/scenarios/nope.yaml does not exist',
    ],
    ['missing title', { title: undefined }, 'VOTE-001.yaml: title:'],
    ['unknown field (a typo)', { platfroms: ['tv-web'] }, 'VOTE-001.yaml: (root):'],
    ['no steps', { steps: [] }, 'VOTE-001.yaml: steps:'],
  ])('%s', (_case, change, message) => {
    const { problems, scenarios } = run({ ...base(), ...change });
    expect(errors(problems).join('\n')).toContain(message);
    expect(scenarios).toEqual([]);
  });

  test('the id must equal the file name', () => {
    expect(errors(run(base(), 'VOTE-002.yaml').problems)).toEqual([
      'VOTE-002.yaml: id: VOTE-001 must equal the file name (VOTE-002)',
    ]);
  });

  test('ids must be unique', () => {
    const text = stringify(base());
    const { problems } = validateScenarioFiles(
      [
        { file: 'VOTE-001.yaml', text },
        { file: 'VOTE-001.yaml', text },
      ],
      ctx,
    );
    expect(errors(problems)).toEqual(['VOTE-001.yaml: id: VOTE-001 is used by more than one file']);
  });

  test.each([
    [
      'at in seconds',
      { at: 't+2s', event: 'poll_close', expect: ['x'] },
      'steps[1].at: must be t+<n>ms',
    ],
    ['at as a number', { at: 2000, event: 'poll_close', expect: ['x'] }, 'steps[1].at:'],
    [
      'negative at after the show started',
      { at: 't-5ms', event: 'poll_close', expect: ['x'] },
      'steps[1].at: t-<n>ms is only for steps before t+0ms',
    ],
    [
      'both event and action',
      { at: 't+2000ms', event: 'goal', action: 'launch', expect: ['x'] },
      'steps[1]: exactly one of event or action',
    ],
    [
      'neither event nor action',
      { at: 't+2000ms', expect: ['x'] },
      'steps[1]: exactly one of event or action',
    ],
    [
      'unknown event type',
      { at: 't+2000ms', event: 'goal_scored', expect: ['x'] },
      'steps[1].event: unknown live-sim event type goal_scored',
    ],
    ['empty expect', { at: 't+2000ms', event: 'goal', expect: [] }, 'steps[1].expect:'],
    ['missing expect', { at: 't+2000ms', event: 'goal' }, 'steps[1].expect:'],
    ['blank expect line', { at: 't+2000ms', event: 'goal', expect: ['  '] }, 'steps[1].expect[0]:'],
    [
      'bad order',
      { at: 't+2000ms', event: 'goal', order: 'reversed', expect: ['x'] },
      'steps[1].order:',
    ],
    ['unknown action', { at: 't+2000ms', action: 'jump', expect: ['x'] }, 'steps[1].action:'],
    [
      'unknown key',
      { at: 't+2000ms', action: { press: 'SIDEWAYS' }, expect: ['x'] },
      'steps[1].action:',
    ],
    [
      'unknown control',
      { at: 't+2000ms', action: { control: 'reboot' }, expect: ['x'] },
      'steps[1].action:',
    ],
    [
      'two-key action',
      { at: 't+2000ms', action: { press: 'OK', vote: 'option-a' }, expect: ['x'] },
      'steps[1].action:',
    ],
    [
      'unknown step field',
      { at: 't+2000ms', event: 'goal', expected: ['x'], expect: ['x'] },
      'steps[1]:',
    ],
  ])('step: %s', (_case, step, message) => {
    expect(errors(run(withStep(step)).problems).join('\n')).toContain(`VOTE-001.yaml: ${message}`);
  });

  test('steps must be in time order; steps in the same tick are fine', () => {
    const data = base();
    const later = { at: 't+5000ms', event: 'goal', expect: ['x'] };
    const earlier = { at: 't+1000ms', event: 'goal', expect: ['x'] };
    expect(errors(run({ ...data, steps: [later, earlier] }).problems)).toEqual([
      'VOTE-001.yaml: steps[1].at: steps must be in time order (t+1000ms comes after t+5000ms)',
    ]);
    expect(run({ ...data, steps: [earlier, earlier] }).problems).toEqual([]);
  });

  test('YAML that does not parse names the file', () => {
    expect(errors(run('id: [VOTE-001\n').problems)[0]).toMatch(/^VOTE-001\.yaml: not valid YAML/);
  });

  test('a file that is not a mapping names the file', () => {
    expect(errors(run('- just\n- a list\n').problems)[0]).toMatch(/^VOTE-001\.yaml: \(root\):/);
  });

  test('every error in one file is reported, not only the first', () => {
    const { problems } = run({ ...base(), priority: 'P9', risks: ['R-77'] });
    expect(errors(problems)).toHaveLength(2);
  });
});

describe('element id warnings', () => {
  test('a word that looks like an element id but is not one is a warning, not an error', () => {
    const { problems, scenarios } = run(
      withStep({
        at: 't+2000ms',
        event: 'poll_close',
        expect: ['poll-pannel shows results; feed-lst is empty.'],
      }),
    );
    expect(scenarios).toHaveLength(1);
    expect(problems).toEqual([
      {
        level: 'warning',
        code: 'unknown-element-id',
        file: 'VOTE-001.yaml',
        message:
          'VOTE-001.yaml: steps[1].expect[0]: poll-pannel is not in test-plan/element-ids.md',
      },
      {
        level: 'warning',
        code: 'unknown-element-id',
        file: 'VOTE-001.yaml',
        message: 'VOTE-001.yaml: steps[1].expect[0]: feed-lst is not in test-plan/element-ids.md',
      },
    ]);
  });

  test('templates, wildcards, poll ids of the live-sim scenario and plain words are fine', () => {
    expect(
      findUnknownElementIds(
        'poll-option--option-a and poll-option--* and feed-item--evt-0042 are visible; announcer reads it; ' +
          'poll-1 and poll-half-time are poll ids; ad_break_end is an event; the ad-overlay. Then match ends.',
        ctx.elementIds,
        ['poll-1', 'poll-half-time'],
      ),
    ).toEqual([]);
  });

  test.each([
    ['score-hom', ['score-hom']],
    ['player-stat and app-rot', ['player-stat', 'app-rot']],
    ['connection-baner.', ['connection-baner']],
    ['match-clok,', ['match-clok']],
    ['announcers', ['announcers']],
    ['poll-opton--option-a', ['poll-opton--option-a']],
    ['the same typo twice: ad-overlai, ad-overlai', ['ad-overlai']],
  ])('%p is flagged', (text, expected) => {
    expect(findUnknownElementIds(text, ctx.elementIds, [])).toEqual(expected);
  });
});

describe('repo context readers', () => {
  test('readRiskIds takes the ids of table rows only', () => {
    expect([...readRiskIds('| R-01 | a |\n|R-12| b |\nR-99 in prose\n| id | risk |\n')]).toEqual([
      'R-01',
      'R-12',
    ]);
  });

  test('readElementIds takes the backticked id in the first column of table rows', () => {
    expect(
      readElementIds(
        '| id | what |\n| --- | --- |\n| `app-root` | root |\n| `feed-item--<event id>` | item |\nprose `x`\n',
      ),
    ).toEqual(['app-root', 'feed-item--<event id>']);
  });
});
