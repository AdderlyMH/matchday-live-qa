import type { LiveEvent } from '../../src/domain/events';
import { envelope } from '../../src/domain/events';
import { createReducer, initialState, isMatchClockRunning, project } from '../../src/domain/state';
import type { InitialConditions, Snapshot } from '../../src/domain/state';
import { events } from '../helpers/fixtures';

const home = { id: 'lumen-bay', name: 'Lumen Bay Lanterns', short_name: 'LBL' };
const away = { id: 'ironvale', name: 'Ironvale Foxes', short_name: 'IVF' };
const poll = {
  id: 'poll-1',
  question: 'Who will score next?',
  options: [
    { id: 'option-a', label: 'Lumen Bay' },
    { id: 'option-b', label: 'Ironvale' },
  ],
  duration_ms: 30000,
};
const reduce = createReducer({ polls: [poll] });

function start(init: Partial<InitialConditions> = {}): Snapshot {
  return initialState({ home, away, flags: { 'polls.enabled': true }, ...init });
}

function fold(state: Snapshot, list: LiveEvent[]): Snapshot {
  return list.reduce(reduce, state);
}

/** Freezes deeply, so any mutation by the reducer throws. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe('initial state (before t+0)', () => {
  test('defaults to a pre-match state with no ad break and no poll', () => {
    expect(start()).toEqual({
      virtual_ms: 0,
      last_seq: 0,
      match: { home, away, score: { home: 0, away: 0 }, period: 'pre_match', match_clock_ms: 0 },
      ad_break: { active: false, started_at_ms: null },
      poll: {
        id: null,
        question: null,
        options: [],
        state: 'none',
        opened_at_ms: null,
        closes_at_ms: null,
      },
      flags: { 'polls.enabled': true },
    });
  });

  test('R-02: holds the scenario state that started before t+0 (ad break since t-30000ms, score, period)', () => {
    const state = start({
      ad_break: { active: true, started_at_ms: -30000 },
      match: { period: 'half_time', score: { home: 1, away: 0 }, match_clock_ms: 2_700_000 },
    });
    expect(state.ad_break).toEqual({ active: true, started_at_ms: -30000 });
    expect(state.match.period).toBe('half_time');
    expect(state.match.score).toEqual({ home: 1, away: 0 });
    expect(state.match.match_clock_ms).toBe(2_700_000);
  });

  test('copies its inputs, so changing them later does not change the state', () => {
    const flags = { 'polls.enabled': true };
    const state = initialState({ home, away, flags });
    flags['polls.enabled'] = false;
    expect(state.flags['polls.enabled']).toBe(true);
  });
});

describe('reduce: one case per event type', () => {
  test('match_start starts the first half with the match clock at 0', () => {
    const [kickOff] = events({ at: 1000, type: 'match_start', payload: {} });
    const state = reduce(start(), kickOff!);
    expect(state.match.period).toBe('first_half');
    expect(state.match.match_clock_ms).toBe(0);
    expect(state.virtual_ms).toBe(1000);
    expect(state.last_seq).toBe(1);
  });

  test('goal adds one to the scoring side only', () => {
    const state = fold(
      start(),
      events(
        { at: 0, type: 'match_start', payload: {} },
        { at: 10, type: 'goal', payload: { team: 'home', scorer: 'A. Brightwater' } },
        { at: 20, type: 'goal', payload: { team: 'away' } },
        { at: 30, type: 'goal', payload: { team: 'away' } },
      ),
    );
    expect(state.match.score).toEqual({ home: 1, away: 2 });
  });

  test('half_time stops the match clock and match_resume restarts it where it stopped', () => {
    const state = fold(
      start(),
      events(
        { at: 0, type: 'match_start', payload: {} },
        { at: 2_700_000, type: 'half_time', payload: {} },
      ),
    );
    expect(state.match.period).toBe('half_time');
    expect(project(state, 3_000_000).match.match_clock_ms).toBe(2_700_000);

    const resumed = reduce(
      state,
      envelope(3, { at: 3_600_000, type: 'match_resume', payload: {} }),
    );
    expect(resumed.match.period).toBe('second_half');
    expect(project(resumed, 3_660_000).match.match_clock_ms).toBe(2_760_000);
  });

  test('match_end ends the match and stops the clock', () => {
    const state = fold(
      start(),
      events(
        { at: 0, type: 'match_start', payload: {} },
        { at: 5000, type: 'match_end', payload: {} },
      ),
    );
    expect(state.match.period).toBe('full_time');
    expect(project(state, 99_000).match.match_clock_ms).toBe(5000);
  });

  test('ad_break_start marks the ad break active from its virtual time', () => {
    const [adStart] = events({ at: 42_000, type: 'ad_break_start', payload: {} });
    expect(reduce(start(), adStart!).ad_break).toEqual({ active: true, started_at_ms: 42_000 });
  });

  test('ad_break_end clears the ad break', () => {
    const [adEnd] = events({ at: 0, type: 'ad_break_end', payload: {} });
    const state = reduce(start({ ad_break: { active: true, started_at_ms: -30000 } }), adEnd!);
    expect(state.ad_break).toEqual({ active: false, started_at_ms: null });
  });

  test('poll_open copies the poll configuration and sets when it closes', () => {
    const [open] = events({ at: 5000, type: 'poll_open', payload: { poll_id: 'poll-1' } });
    expect(reduce(start(), open!).poll).toEqual({
      id: 'poll-1',
      question: 'Who will score next?',
      options: poll.options,
      state: 'open',
      opened_at_ms: 5000,
      closes_at_ms: 35_000,
    });
  });

  test('poll_open for a poll the reducer does not know leaves the poll unchanged', () => {
    const [open] = events({ at: 0, type: 'poll_open', payload: { poll_id: 'poll-9' } });
    const state = reduce(start(), open!);
    expect(state.poll.state).toBe('none');
    expect(state.last_seq).toBe(1);
  });

  test('poll_close closes the open poll at its virtual time', () => {
    const state = fold(
      start(),
      events(
        { at: 0, type: 'poll_open', payload: { poll_id: 'poll-1' } },
        { at: 20_000, type: 'poll_close', payload: { poll_id: 'poll-1' } },
      ),
    );
    expect(state.poll).toMatchObject({ id: 'poll-1', state: 'closed', closes_at_ms: 20_000 });
  });

  test('R-04: poll_close for another poll, or a second poll_close, changes nothing', () => {
    const open = fold(
      start(),
      events(
        { at: 0, type: 'poll_open', payload: { poll_id: 'poll-1' } },
        { at: 1, type: 'poll_close', payload: { poll_id: 'poll-2' } },
      ),
    );
    expect(open.poll.state).toBe('open');

    const closed = reduce(
      open,
      envelope(3, { at: 2, type: 'poll_close', payload: { poll_id: 'poll-1' } }),
    );
    const again = reduce(
      closed,
      envelope(4, { at: 9, type: 'poll_close', payload: { poll_id: 'poll-1' } }),
    );
    expect(again.poll).toEqual(closed.poll);
  });

  test('R-06: flag_change sets the flag', () => {
    const [change] = events({
      at: 0,
      type: 'flag_change',
      payload: { name: 'polls.enabled', enabled: false },
    });
    expect(reduce(start(), change!).flags).toEqual({ 'polls.enabled': false });
  });
});

describe('reduce is pure', () => {
  test('never mutates the previous state', () => {
    const before = deepFreeze(start({ ad_break: { active: true, started_at_ms: -1 } }));
    const all = events(
      { at: 0, type: 'match_start', payload: {} },
      { at: 1, type: 'goal', payload: { team: 'home' } },
      { at: 2, type: 'ad_break_start', payload: {} },
      { at: 3, type: 'ad_break_end', payload: {} },
      { at: 4, type: 'poll_open', payload: { poll_id: 'poll-1' } },
      { at: 5, type: 'poll_close', payload: { poll_id: 'poll-1' } },
      { at: 6, type: 'half_time', payload: {} },
      { at: 7, type: 'match_resume', payload: {} },
      { at: 8, type: 'flag_change', payload: { name: 'polls.enabled', enabled: false } },
      { at: 9, type: 'match_end', payload: {} },
    );
    for (const event of all) expect(() => reduce(before, deepFreeze(event))).not.toThrow();
  });

  test('the same events always give the same state', () => {
    const list = events(
      { at: 0, type: 'match_start', payload: {} },
      { at: 100, type: 'goal', payload: { team: 'away' } },
    );
    expect(fold(start(), list)).toEqual(fold(start(), list));
  });
});

describe('project', () => {
  test('runs the match clock to the current virtual time only while the ball is in play', () => {
    const playing = fold(start(), events({ at: 1000, type: 'match_start', payload: {} }));
    expect(project(playing, 4000)).toMatchObject({
      virtual_ms: 4000,
      match: { match_clock_ms: 3000 },
    });
    expect(project(start(), 4000).match.match_clock_ms).toBe(0);
  });

  test('never moves time backwards', () => {
    const state = fold(start(), events({ at: 5000, type: 'match_start', payload: {} }));
    expect(project(state, 1000).virtual_ms).toBe(5000);
  });

  test.each([
    ['pre_match', false],
    ['first_half', true],
    ['half_time', false],
    ['second_half', true],
    ['full_time', false],
  ] as const)('%s: match clock running = %s', (period, running) => {
    expect(isMatchClockRunning(period)).toBe(running);
  });
});
