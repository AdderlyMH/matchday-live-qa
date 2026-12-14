import { buildView, focusLayout, isPollPanelVisible } from '../../src/app/view-model';
import type { ViewInput } from '../../src/app/view-model';
import { initialGameState, reduceGame } from '../../src/logic/game-state';
import type { GameState } from '../../src/logic/game-state';
import type { LiveEvent } from '../../src/logic/messages';
import { AD_BREAK_END, event, POLL_1, POLL_CLOSE, POLL_OPEN, snapshot } from '../helpers/fixtures';

function game(...events: LiveEvent[]): GameState {
  let state = reduceGame(initialGameState, { type: 'poll_configs', polls: [POLL_1] });
  state = reduceGame(state, { type: 'snapshot', snapshot: snapshot(), reset: false });
  return reduceGame(state, { type: 'events', events });
}

function input(overrides: Partial<ViewInput> = {}): ViewInput {
  return {
    game: game(AD_BREAK_END, POLL_OPEN),
    tallies: {},
    votes: {},
    dismissed: new Set(),
    liveStatus: 'connected',
    voteStatus: 'connected',
    serverNowMs: 2000,
    ...overrides,
  };
}

const flagOff = event(3, 'flag_change', { name: 'polls.enabled', enabled: false });

describe('poll panel visibility (R-01, R-06)', () => {
  test('visible when the poll is open, no ad break, flag on and the config known', () => {
    expect(isPollPanelVisible(game(AD_BREAK_END, POLL_OPEN), new Set())).toBe(true);
  });

  test('R-01: never visible during an ad break, even with the poll open', () => {
    const duringAd = game(POLL_OPEN); // ad break still active
    expect(duringAd.polls['poll-1']?.phase).toBe('open');
    expect(isPollPanelVisible(duringAd, new Set())).toBe(false);
  });

  test('R-06: the kill switch hides it', () => {
    expect(isPollPanelVisible(game(AD_BREAK_END, POLL_OPEN, flagOff), new Set())).toBe(false);
  });

  test('R-01: hidden while the poll configuration is unknown', () => {
    let state = reduceGame(initialGameState, {
      type: 'snapshot',
      snapshot: snapshot(),
      reset: false,
    });
    state = reduceGame(state, { type: 'events', events: [AD_BREAK_END, POLL_OPEN] });
    expect(isPollPanelVisible(state, new Set())).toBe(false);
  });

  test('a closed poll shows results until dismissed', () => {
    const closed = game(AD_BREAK_END, POLL_OPEN, POLL_CLOSE);
    expect(isPollPanelVisible(closed, new Set())).toBe(true);
    expect(isPollPanelVisible(closed, new Set(['poll-1']))).toBe(false);
  });

  test('no poll, or a poll not open yet, shows nothing', () => {
    expect(isPollPanelVisible(game(AD_BREAK_END), new Set())).toBe(false);
    const notOpen = reduceGame(game(AD_BREAK_END), {
      type: 'snapshot',
      snapshot: snapshot({
        ad_break: { active: false, started_at_ms: null },
        poll: { id: 'poll-1', question: 'Q', options: POLL_1.options, state: 'none' },
      }),
      reset: false,
    });
    expect(isPollPanelVisible(notOpen, new Set())).toBe(false);
  });
});

describe('buildView', () => {
  test('score bar, clock, period, player state, feed', () => {
    const view = buildView(input({ game: game(AD_BREAK_END) }));
    expect(view.match).toEqual({
      homeName: 'Lumen Bay Lanterns',
      awayName: 'Ironvale Foxes',
      homeShort: 'LBL',
      awayShort: 'IVF',
      homeScore: 1,
      awayScore: 0,
      clock: '45:00',
      period: 'Half time',
    });
    expect(view.playerState).toBe('playing');
    expect(view.adVisible).toBe(false);
    expect(view.feed.map((f) => f.id)).toEqual(['evt-0001']);
    expect(view.poll).toBeNull();
  });

  test('R-01: during an ad break: player "ad", ad overlay on, no poll', () => {
    const view = buildView(input({ game: game(POLL_OPEN) }));
    expect(view.playerState).toBe('ad');
    expect(view.adVisible).toBe(true);
    expect(view.poll).toBeNull();
  });

  test('no match yet (before the first snapshot)', () => {
    expect(buildView(input({ game: initialGameState })).match).toBeNull();
  });

  test('R-05: an open poll: countdown by the server clock, live counts and percentages', () => {
    const view = buildView(
      input({
        serverNowMs: 2000,
        tallies: {
          'poll-1': {
            pollId: 'poll-1',
            state: 'open',
            counts: { 'option-a': 1, 'option-b': 3 },
            total: 4,
            version: 4,
          },
        },
      }),
    );
    expect(view.poll).toMatchObject({
      id: 'poll-1',
      question: 'Who will score next?',
      phase: 'open',
      countdown: '0:28',
      total: 4,
      selectable: true,
      voteStatus: '',
    });
    expect(view.poll?.options).toEqual([
      { id: 'option-a', label: 'Lumen Bay Lanterns', count: 1, percent: 25, chosen: false },
      { id: 'option-b', label: 'Ironvale Foxes', count: 3, percent: 75, chosen: false },
      { id: 'option-c', label: 'No more goals', count: 0, percent: 0, chosen: false },
    ]);
  });

  test('vote status text and the chosen option', () => {
    const sending = buildView(
      input({ votes: { 'poll-1': { kind: 'sending', optionId: 'option-b', attempt: 1 } } }),
    );
    expect(sending.poll?.voteStatus).toBe('Vote sent');
    expect(sending.poll?.options.find((o) => o.chosen)?.id).toBe('option-b');
    const already = buildView(
      input({ votes: { 'poll-1': { kind: 'already_voted', optionId: 'option-a' } } }),
    );
    expect(already.poll?.voteStatus).toBe('Already voted: Lumen Bay Lanterns');
    const closedOut = buildView(
      input({ votes: { 'poll-1': { kind: 'poll_closed', optionId: 'option-a' } } }),
    );
    expect(closedOut.poll?.options.some((o) => o.chosen)).toBe(false);
    const unknownLabel = buildView(
      input({ votes: { 'poll-1': { kind: 'already_voted', optionId: 'option-z' } } }),
    );
    expect(unknownLabel.poll?.voteStatus).toBe('Already voted: option-z');
  });

  test('results after close: phase results, not selectable, countdown "Closed"', () => {
    const view = buildView(input({ game: game(AD_BREAK_END, POLL_OPEN, POLL_CLOSE) }));
    expect(view.poll).toMatchObject({ phase: 'results', selectable: false, countdown: 'Closed' });
  });

  test('connection banner when either socket is down', () => {
    expect(buildView(input()).connectionDown).toBe(false);
    expect(buildView(input({ liveStatus: 'reconnecting' })).connectionDown).toBe(true);
    expect(buildView(input({ voteStatus: 'connecting' })).connectionDown).toBe(true);
  });
});

describe('focusLayout', () => {
  test('R-11: an open poll is a vertical list of options left of the feed', () => {
    expect(focusLayout(buildView(input()))).toEqual({
      groups: [
        {
          id: 'poll',
          items: ['poll-option--option-a', 'poll-option--option-b', 'poll-option--option-c'],
          claimsFocus: true,
        },
        { id: 'feed', items: ['feed-list'] },
      ],
    });
  });

  test('R-11: results offer only poll-dismiss; no poll leaves only feed-list', () => {
    const results = buildView(input({ game: game(AD_BREAK_END, POLL_OPEN, POLL_CLOSE) }));
    expect(focusLayout(results).groups[0]).toEqual({
      id: 'poll',
      items: ['poll-dismiss'],
      claimsFocus: true,
    });
    expect(focusLayout(buildView(input({ game: game(AD_BREAK_END) })))).toEqual({
      groups: [
        { id: 'poll', items: [], claimsFocus: true },
        { id: 'feed', items: ['feed-list'] },
      ],
    });
  });
});
