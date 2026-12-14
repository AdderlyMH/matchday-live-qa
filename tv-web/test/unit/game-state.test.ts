import {
  formatMatchClock,
  initialGameState,
  matchClockMs,
  periodLabel,
  reduceGame,
} from '../../src/logic/game-state';
import type { GameState } from '../../src/logic/game-state';
import type { LiveEvent } from '../../src/logic/messages';
import { AD_BREAK_END, event, POLL_1, POLL_CLOSE, POLL_OPEN, snapshot } from '../helpers/fixtures';

/** Freezes every nested object, so any write throws (test files run in strict mode). */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function fromSnapshot(s = snapshot()): GameState {
  return reduceGame(initialGameState, { type: 'snapshot', snapshot: s, reset: false });
}

function apply(state: GameState, ...events: LiveEvent[]): GameState {
  return reduceGame(state, { type: 'events', events });
}

function withConfigs(state: GameState = initialGameState): GameState {
  return reduceGame(state, { type: 'poll_configs', polls: [POLL_1] });
}

describe('game-state: snapshot', () => {
  test('R-02: a snapshot sets match, ad break, poll, flags, run and the applied seq', () => {
    const state = fromSnapshot(
      snapshot({
        run: 3,
        last_seq: 7,
        virtual_ms: 12000,
        ad_break: { active: false, started_at_ms: null },
        poll: {
          id: 'poll-1',
          question: POLL_1.question,
          options: POLL_1.options,
          state: 'open',
          opened_at_ms: 10000,
          closes_at_ms: 40000,
        },
      }),
    );
    expect(state).toMatchObject({
      run: 3,
      appliedSeq: 7,
      serverTimeMs: 12000,
      adBreak: { active: false },
      currentPollId: 'poll-1',
      polls: { 'poll-1': { phase: 'open', openedAtMs: 10000, closesAtMs: 40000 } },
      flags: { 'polls.enabled': true },
      feed: [],
    });
    expect(state.match).toMatchObject({ score: { home: 1, away: 0 }, period: 'half_time' });
    // The snapshot's poll gives a config too (duration from its open and close times).
    expect(state.pollConfigs['poll-1']).toEqual({ ...POLL_1, duration_ms: 30000 });
  });

  test('a closed poll in the snapshot is closed; no poll means no current poll', () => {
    const closed = fromSnapshot(
      snapshot({
        poll: {
          id: 'poll-1',
          question: 'Q',
          options: POLL_1.options,
          state: 'closed',
          opened_at_ms: 0,
          closes_at_ms: 9000,
        },
      }),
    );
    expect(closed.polls['poll-1']).toEqual({ phase: 'closed', openedAtMs: 0, closesAtMs: 9000 });
    expect(closed.pollConfigs['poll-1']?.duration_ms).toBeNull();
    expect(fromSnapshot().currentPollId).toBeNull();
  });

  test('R-02: a snapshot replaces state but keeps poll configs fetched for this connection', () => {
    let state = withConfigs();
    state = fromSnapshotOn(state, snapshot());
    expect(state.pollConfigs['poll-1']).toEqual(POLL_1);
  });

  test('R-02: a plain snapshot of the same run keeps the feed; reset:true drops everything', () => {
    let state = apply(fromSnapshot(), AD_BREAK_END);
    expect(state.feed).toHaveLength(1);
    state = reduceGame(state, {
      type: 'snapshot',
      snapshot: snapshot({ last_seq: 1 }),
      reset: false,
    });
    expect(state.feed).toHaveLength(1);
    state = reduceGame(state, { type: 'snapshot', snapshot: snapshot(), reset: true });
    expect(state.feed).toEqual([]);
    expect(state.appliedSeq).toBe(0);
  });

  test('R-02: a snapshot from another run drops the feed and per-poll state', () => {
    let state = apply(withConfigs(fromSnapshot()), AD_BREAK_END, POLL_OPEN);
    state = reduceGame(state, { type: 'snapshot', snapshot: snapshot({ run: 2 }), reset: false });
    expect(state.feed).toEqual([]);
    expect(state.polls).toEqual({});
    expect(state.currentPollId).toBeNull();
    expect(state.run).toBe(2);
  });
});

function fromSnapshotOn(state: GameState, s = snapshot()): GameState {
  return reduceGame(state, { type: 'snapshot', snapshot: s, reset: false });
}

describe('game-state: events', () => {
  test('R-01: ad_break_end then poll_open in one batch: no ad, poll open, feed newest first', () => {
    const state = apply(withConfigs(fromSnapshot()), AD_BREAK_END, POLL_OPEN);
    expect(state.adBreak.active).toBe(false);
    expect(state.currentPollId).toBe('poll-1');
    expect(state.polls['poll-1']).toEqual({ phase: 'open', openedAtMs: 0, closesAtMs: 30000 });
    expect(state.appliedSeq).toBe(2);
    expect(state.feed.map((f) => [f.id, f.kind, f.text])).toEqual([
      ['evt-0002', 'poll_open', 'Poll open: Who will score next?'],
      ['evt-0001', 'ad_break_end', 'Back to the match'],
    ]);
  });

  test('R-04: an event at or below the applied seq is ignored (no double goal)', () => {
    const goal = event(1, 'goal', { team: 'home' });
    const once = apply(fromSnapshot(), goal);
    const twice = apply(once, goal);
    expect(twice).toBe(once);
    expect(twice.match?.score).toEqual({ home: 2, away: 0 });
  });

  test('goal: score, feed text with scorer and score line', () => {
    const state = apply(
      fromSnapshot(),
      event(1, 'goal', { team: 'away', scorer: 'K. Ostrander' }),
      event(2, 'goal', { team: 'home' }),
    );
    expect(state.match?.score).toEqual({ home: 2, away: 1 });
    expect(state.feed.map((f) => f.text)).toEqual([
      'Goal: Lumen Bay Lanterns. 2–1',
      'Goal: Ironvale Foxes (K. Ostrander). 1–1',
    ]);
  });

  test('match_start, half_time, match_resume and match_end move the period and the match clock', () => {
    let state = fromSnapshot(snapshot({ match: { period: 'pre_match', match_clock_ms: 0 } }));
    state = apply(state, event(1, 'match_start', {}, 1000));
    expect(state.match?.period).toBe('first_half');
    expect(matchClockMs(state, 61_000)).toBe(60_000);
    state = apply(state, event(2, 'half_time', {}, 2_701_000));
    expect(matchClockMs(state, 3_000_000)).toBe(2_700_000);
    state = apply(state, event(3, 'match_resume', {}, 3_601_000));
    expect(matchClockMs(state, 3_602_000)).toBe(2_701_000);
    state = apply(state, event(4, 'match_end', {}, 6_301_000));
    expect(state.match?.period).toBe('full_time');
    expect(matchClockMs(state, 9_999_999)).toBe(5_400_000);
    expect(state.feed.map((f) => f.kind)).toEqual(['full_time', 'half_time', 'kick_off']);
  });

  test('ad_break_start and ad_break_end', () => {
    let state = fromSnapshot(snapshot({ ad_break: { active: false, started_at_ms: null } }));
    state = apply(state, event(1, 'ad_break_start', {}, 5));
    expect(state.adBreak.active).toBe(true);
    expect(state.feed[0]).toMatchObject({
      id: 'evt-0001',
      kind: 'ad_break_start',
      text: 'Ad break',
    });
    state = apply(state, event(2, 'ad_break_end', {}, 9));
    expect(state.adBreak.active).toBe(false);
  });

  test('poll_close closes the poll at its time and adds a feed item', () => {
    const state = apply(withConfigs(fromSnapshot()), AD_BREAK_END, POLL_OPEN, POLL_CLOSE);
    expect(state.polls['poll-1']).toEqual({ phase: 'closed', openedAtMs: 0, closesAtMs: 30000 });
    expect(state.feed[0]).toMatchObject({
      kind: 'poll_close',
      text: 'Poll closed: Who will score next?',
    });
  });

  test('R-04: a poll_open after the poll closed does not reopen it', () => {
    const closed = apply(withConfigs(fromSnapshot()), AD_BREAK_END, POLL_OPEN, POLL_CLOSE);
    const again = apply(closed, event(4, 'poll_open', { poll_id: 'poll-1' }, 31000));
    expect(again.polls['poll-1']?.phase).toBe('closed');
    expect(again.appliedSeq).toBe(4);
  });

  test('R-01: poll_open before its config is known: open with no close time, filled in when configs arrive', () => {
    let state = apply(fromSnapshot(), AD_BREAK_END, POLL_OPEN);
    expect(state.polls['poll-1']).toEqual({ phase: 'open', openedAtMs: 0, closesAtMs: null });
    expect(state.feed[0]?.text).toBe('Poll open');
    state = withConfigs(state);
    expect(state.polls['poll-1']?.closesAtMs).toBe(30000);
  });

  test('poll_close for a poll never seen open still records it closed', () => {
    const state = apply(fromSnapshot(), POLL_CLOSE);
    expect(state.polls['poll-1']).toEqual({ phase: 'closed', openedAtMs: null, closesAtMs: 30000 });
    expect(state.feed[0]?.text).toBe('Poll closed');
  });

  test('R-06: flag_change sets the flag', () => {
    const state = apply(
      fromSnapshot(),
      event(1, 'flag_change', { name: 'polls.enabled', enabled: false }),
    );
    expect(state.flags['polls.enabled']).toBe(false);
    expect(state.feed).toEqual([]);
  });

  test('R-08: unknown event types and bad payloads are ignored but their seq is applied', () => {
    const before = fromSnapshot();
    const state = apply(
      before,
      event(1, 'var_check', { minute: 12 }),
      event(2, 'goal', { team: 'x' }),
    );
    expect(state.appliedSeq).toBe(2);
    expect(state.match).toEqual(before.match);
    expect(state.feed).toEqual([]);
  });

  test('server time only moves forward with event times', () => {
    const state = apply(
      fromSnapshot(snapshot({ virtual_ms: 500 })),
      event(1, 'match_start', {}, 100),
    );
    expect(state.serverTimeMs).toBe(500);
  });

  test('events before any snapshot only advance the seq (no match to change)', () => {
    const state = apply(
      initialGameState,
      event(1, 'goal', { team: 'home' }),
      event(2, 'match_end'),
    );
    expect(state.match).toBeNull();
    expect(state.appliedSeq).toBe(2);
  });

  test('the reducer is pure: a deeply frozen input state is never written to', () => {
    const before = deepFreeze(withConfigs(fromSnapshot()));
    const after = apply(before, AD_BREAK_END, POLL_OPEN, event(3, 'goal', { team: 'home' }));
    expect(after).not.toBe(before);
    expect(before.appliedSeq).toBe(0);
    expect(() => withConfigs(deepFreeze(after))).not.toThrow();
  });

  test('the feed keeps the newest 50 items, keyed by event id', () => {
    let state = fromSnapshot(snapshot({ ad_break: { active: false, started_at_ms: null } }));
    for (let seq = 1; seq <= 60; seq += 1) {
      state = apply(state, event(seq, seq % 2 ? 'ad_break_start' : 'ad_break_end', {}, seq));
    }
    expect(state.feed).toHaveLength(50);
    expect(state.feed[0]?.id).toBe('evt-0060');
    expect(new Set(state.feed.map((f) => f.id)).size).toBe(50);
  });
});

describe('game-state: formatting', () => {
  test.each([
    [0, '00:00'],
    [61_999, '01:01'],
    [2_700_000, '45:00'],
    [5_999_000, '99:59'],
    [6_000_000, '100:00'],
  ])('formatMatchClock(%i) is %s', (ms, text) => {
    expect(formatMatchClock(ms)).toBe(text);
  });

  test.each([
    ['pre_match', 'Pre-match'],
    ['first_half', 'First half'],
    ['half_time', 'Half time'],
    ['second_half', 'Second half'],
    ['full_time', 'Full time'],
    ['extra_time', 'extra_time'],
  ])('R-08: periodLabel(%s) is %s (unknown values shown as they are)', (period, label) => {
    expect(periodLabel(period)).toBe(label);
  });

  test('matchClockMs is 0 with no match, and frozen when no server time is known', () => {
    expect(matchClockMs(initialGameState, 1000)).toBe(0);
    const state = apply(
      fromSnapshot(snapshot({ match: { period: 'pre_match', match_clock_ms: 0 } })),
      event(1, 'match_start', {}, 0),
    );
    expect(matchClockMs(state, null)).toBe(0);
  });
});
