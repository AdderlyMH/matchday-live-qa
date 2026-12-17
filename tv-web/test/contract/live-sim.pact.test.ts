/**
 * @jest-environment node
 */
/**
 * tv-web's contract with live-sim (contracts/pacts/tv-web-live-sim.json).
 * Every message tv-web handles from GET /live (snapshot, snapshot with reset,
 * resumed, and each of the ten event types it switches on) and the two HTTP
 * calls it makes (GET /polls, GET /time) go through tv-web's real decoder,
 * reducer, live client and API, and each test asserts what tv-web does with
 * them. live-sim's provider test replays every interaction from live-sim's
 * real engine (live-sim/test/contract).
 */
import { MatchersV3 } from '@pact-foundation/pact';
import { createApi } from '../../src/app/api';
import { reduceGame, initialGameState } from '../../src/logic/game-state';
import type { GameState } from '../../src/logic/game-state';
import { LiveClient } from '../../src/logic/live-client';
import type { LiveBatch } from '../../src/logic/live-client';
import { parseLiveMessage, parsePollsResponse } from '../../src/logic/messages';
import type { PollConfigWire, Snapshot } from '../../src/logic/messages';
import type { ConnectionStatus } from '../../src/logic/socket';
import { FakeScheduler } from '../helpers/fake-scheduler';
import { fakeSockets } from '../helpers/fake-socket';
import { msg, snapshot } from '../helpers/fixtures';
import { freshPact, wire } from './pact';

const { boolean, eachLike, integer, like, string } = MatchersV3;

const pact = freshPact('live-sim');
const PAGE_URL = 'http://tv.test/';

const STATE_POLL_OPEN = 'the half-time poll of full-match-demo is open';
const STATE_NEW_RUN = 'full-match-demo has a new run and the client was on the previous one';
const STATE_RESUME = 'full-match-demo has emitted events up to the first goal';
const STATE_EVENT = 'full-match-demo emits an event';
const STATE_LOADED = 'full-match-demo is loaded';

const HALF_TIME_POLL: PollConfigWire = {
  id: 'poll-half-time',
  question: 'Who had the better first half?',
  options: [
    { id: 'option-a', label: 'Lumen Bay Lanterns' },
    { id: 'option-b', label: 'Ironvale Foxes' },
    { id: 'option-c', label: 'Even' },
  ],
  duration_ms: 30000,
};

/** The snapshot fields tv-web reads (SnapshotSchema in src/logic/messages.ts). Not ad_break.started_at_ms. */
function snapshotBody(
  poll: unknown,
  values: {
    run: number;
    virtual_ms: number;
    last_seq: number;
    score: [number, number];
    period: string;
    clock: number;
  },
) {
  return {
    run: integer(values.run),
    virtual_ms: integer(values.virtual_ms),
    last_seq: integer(values.last_seq),
    match: {
      home: {
        id: string('lumen-bay'),
        name: string('Lumen Bay Lanterns'),
        short_name: string('LBL'),
      },
      away: { id: string('ironvale'), name: string('Ironvale Foxes'), short_name: string('IVF') },
      score: { home: integer(values.score[0]), away: integer(values.score[1]) },
      // Shown as it is when unknown: the type is enough.
      period: string(values.period),
      match_clock_ms: integer(values.clock),
    },
    ad_break: { active: boolean(false) },
    poll,
    // The kill switch: tv-web turns voting off when polls.enabled is false.
    flags: like({ 'polls.enabled': true }),
  };
}

function apply(state: GameState, data: string): GameState {
  const message = parseLiveMessage(data);
  if (!message) throw new Error(`tv-web could not read ${data}`);
  if (message.type === 'snapshot') {
    return reduceGame(state, {
      type: 'snapshot',
      snapshot: message.snapshot,
      reset: message.reset,
    });
  }
  if (message.type === 'event')
    return reduceGame(state, { type: 'events', events: [message.event] });
  throw new Error(`not a state message: ${message.type}`);
}

/** tv-web state before an event: the full-match-demo teams, 0-0 or 1-0, in `period`, poll configs known. */
function stateBefore(period: string, overrides: Partial<Snapshot> = {}): GameState {
  const withConfigs = reduceGame(initialGameState, {
    type: 'poll_configs',
    polls: [HALF_TIME_POLL],
  });
  const base = snapshot({
    last_seq: 0,
    match: { period, score: { home: 1, away: 0 } },
    ad_break: { active: false, started_at_ms: null },
  });
  return reduceGame(withConfigs, {
    type: 'snapshot',
    snapshot: { ...base, ...overrides },
    reset: false,
  });
}

describe('tv-web consumes live-sim GET /live', () => {
  test('a snapshot with a poll open: tv-web draws the score, the open poll and its close time, and the kill switch', async () => {
    await pact
      .addAsynchronousInteraction()
      .given(STATE_POLL_OPEN)
      .expectsToReceive('a snapshot with the half-time poll open', (b) =>
        b.withJSONContent({
          type: 'snapshot',
          snapshot: snapshotBody(
            {
              id: string('poll-half-time'),
              question: string('Who had the better first half?'),
              options: eachLike({ id: string('option-a'), label: string('Lumen Bay Lanterns') }),
              state: 'open', // tv-web branches on it
              opened_at_ms: integer(2_760_000),
              closes_at_ms: integer(2_790_000),
            },
            {
              run: 1,
              virtual_ms: 2_760_000,
              last_seq: 6,
              score: [1, 0],
              period: 'half_time',
              clock: 2_700_000,
            },
          ),
        }),
      )
      .executeTest((m) => {
        const state = apply(initialGameState, wire(m.contents.content));
        expect(state.match?.score).toEqual({ home: 1, away: 0 });
        expect(state.match?.period).toBe('half_time');
        expect(state.currentPollId).toBe('poll-half-time');
        expect(state.polls['poll-half-time']).toEqual({
          phase: 'open',
          openedAtMs: 2_760_000,
          closesAtMs: 2_790_000,
        });
        expect(state.pollConfigs['poll-half-time']?.question).toBe(
          'Who had the better first half?',
        );
        expect(state.flags).toEqual({ 'polls.enabled': true });
        expect(state.appliedSeq).toBe(6);
        return Promise.resolve();
      });
  });

  test('a snapshot with reset: tv-web drops the old run (feed, polls) and starts again', async () => {
    await pact
      .addAsynchronousInteraction()
      .given(STATE_NEW_RUN)
      .expectsToReceive('a snapshot with reset after a new run', (b) =>
        b.withJSONContent({
          type: 'snapshot',
          reset: true,
          snapshot: snapshotBody(
            {
              id: null,
              question: null,
              options: [],
              state: 'none',
              opened_at_ms: null,
              closes_at_ms: null,
            },
            { run: 2, virtual_ms: 0, last_seq: 0, score: [0, 0], period: 'pre_match', clock: 0 },
          ),
        }),
      )
      .executeTest((m) => {
        const before = apply(
          stateBefore('first_half'),
          wire(
            msg.event({
              id: 'evt-0001',
              seq: 1,
              at: 0,
              type: 'poll_open',
              payload: { poll_id: 'poll-half-time' },
            }),
          ),
        );
        expect(before.feed).toHaveLength(1);
        const state = apply(before, wire(m.contents.content));
        expect(state.run).toBe(2);
        expect(state.feed).toEqual([]);
        expect(state.polls).toEqual({});
        expect(state.currentPollId).toBeNull();
        expect(state.match?.period).toBe('pre_match');
        return Promise.resolve();
      });
  });

  test('resumed: tv-web keeps its state and applies the events that follow', async () => {
    await pact
      .addAsynchronousInteraction()
      .given(STATE_RESUME)
      .expectsToReceive('a resume on the same run', (b) =>
        b.withJSONContent({ type: 'resumed', from_seq: integer(1), run: integer(1) }),
      )
      .executeTest(async (m) => {
        const scheduler = new FakeScheduler();
        const sockets = fakeSockets();
        const batches: LiveBatch[] = [];
        const statuses: ConnectionStatus[] = [];
        const client = new LiveClient({
          url: 'ws://tv.test/live-sim/live',
          createSocket: sockets.factory,
          scheduler,
          onBatch: (batch) => batches.push(batch),
          onStatus: (status) => statuses.push(status),
        });
        client.start();
        const first = await sockets.whenCount(1);
        first.open();
        first.send(msg.snapshot(snapshot({ last_seq: 1, run: 1 })));
        scheduler.flushFrames();
        first.drop(1006);
        scheduler.advance(250);
        const second = await sockets.whenCount(2);
        expect(second.query).toEqual({ since: '1', run: '1' });
        second.open();
        second.send(wire(m.contents.content));
        second.send(
          msg.event({
            id: 'evt-0002',
            seq: 2,
            at: 754_000,
            type: 'goal',
            payload: { team: 'home' },
          }),
        );
        scheduler.flushFrames();
        expect(batches.at(-1)).toMatchObject({
          snapshot: null,
          events: [expect.objectContaining({ seq: 2 })],
        });
        expect(statuses.at(-1)).toBe('connected');
        client.stop();
      });
  });

  interface EventCase {
    type: string;
    seq: number;
    at: number;
    /** Only the payload fields tv-web reads; none for the events it applies by type alone. */
    payload?: Record<string, unknown>;
    before: GameState;
    then: (state: GameState) => void;
  }

  const EVENTS: EventCase[] = [
    {
      type: 'match_start',
      seq: 1,
      at: 0,
      before: stateBefore('pre_match'),
      then: (s) => {
        expect(s.match?.period).toBe('first_half');
        expect(s.feed[0]).toMatchObject({ kind: 'kick_off', text: 'Kick-off' });
      },
    },
    {
      type: 'goal',
      seq: 2,
      at: 754_000,
      payload: { team: 'home', scorer: string('A. Brightwater') },
      before: stateBefore('first_half', {
        match: { ...snapshot().match, period: 'first_half', score: { home: 0, away: 0 } },
      }),
      then: (s) => {
        expect(s.match?.score).toEqual({ home: 1, away: 0 });
        expect(s.feed[0]).toMatchObject({
          kind: 'goal',
          text: 'Goal: Lumen Bay Lanterns (A. Brightwater). 1–0',
        });
      },
    },
    {
      type: 'half_time',
      seq: 3,
      at: 2_700_000,
      before: stateBefore('first_half'),
      then: (s) => {
        expect(s.match?.period).toBe('half_time');
        expect(s.feed[0]).toMatchObject({ kind: 'half_time', text: 'Half time' });
      },
    },
    {
      type: 'ad_break_start',
      seq: 4,
      at: 2_700_000,
      before: stateBefore('half_time'),
      then: (s) => {
        expect(s.adBreak).toEqual({ active: true });
        expect(s.feed[0]).toMatchObject({ kind: 'ad_break_start' });
      },
    },
    {
      type: 'ad_break_end',
      seq: 5,
      at: 2_760_000,
      before: stateBefore('half_time', { ad_break: { active: true, started_at_ms: 2_700_000 } }),
      then: (s) => {
        expect(s.adBreak).toEqual({ active: false });
        expect(s.feed[0]).toMatchObject({ kind: 'ad_break_end', text: 'Back to the match' });
      },
    },
    {
      type: 'poll_open',
      seq: 6,
      at: 2_760_000,
      payload: { poll_id: string('poll-half-time') },
      before: stateBefore('half_time'),
      then: (s) => {
        expect(s.currentPollId).toBe('poll-half-time');
        expect(s.polls['poll-half-time']).toEqual({
          phase: 'open',
          openedAtMs: 2_760_000,
          closesAtMs: 2_790_000,
        });
        expect(s.feed[0]).toMatchObject({
          kind: 'poll_open',
          text: 'Poll open: Who had the better first half?',
        });
      },
    },
    {
      type: 'poll_close',
      seq: 7,
      at: 2_790_000,
      payload: { poll_id: string('poll-half-time') },
      before: stateBefore('half_time'),
      then: (s) => {
        expect(s.polls['poll-half-time']?.phase).toBe('closed');
        expect(s.feed[0]).toMatchObject({
          kind: 'poll_close',
          text: 'Poll closed: Who had the better first half?',
        });
      },
    },
    {
      type: 'match_resume',
      seq: 8,
      at: 3_600_000,
      before: stateBefore('half_time'),
      then: (s) => expect(s.match?.period).toBe('second_half'),
    },
    {
      type: 'match_end',
      seq: 10,
      at: 6_300_000,
      before: stateBefore('second_half'),
      then: (s) => {
        expect(s.match?.period).toBe('full_time');
        expect(s.feed[0]).toMatchObject({ kind: 'full_time', text: 'Full time' });
      },
    },
    {
      type: 'flag_change',
      seq: 11,
      at: 6_300_000,
      payload: { name: string('polls.enabled'), enabled: boolean(false) },
      before: stateBefore('full_time'),
      then: (s) => expect(s.flags['polls.enabled']).toBe(false),
    },
  ];

  test.each(EVENTS.map((e) => [e.type, e] as const))(
    'a %s event: tv-web applies it',
    async (type, c) => {
      await pact
        .addAsynchronousInteraction()
        .given(STATE_EVENT, { type })
        .expectsToReceive(`a ${type} event`, (b) =>
          b.withJSONContent({
            type: 'event',
            event: {
              id: string(`evt-${String(c.seq).padStart(4, '0')}`),
              seq: integer(c.seq),
              at: integer(c.at),
              type, // tv-web switches on it
              ...(c.payload ? { payload: c.payload } : {}),
            },
          }),
        )
        .executeTest((m) => {
          const state = apply(c.before, wire(m.contents.content));
          expect(state.appliedSeq).toBe(c.seq);
          c.then(state);
          return Promise.resolve();
        });
    },
  );
});

describe('tv-web consumes live-sim HTTP', () => {
  const settings = (url: string) => ({ member: 'member-a', live: url, vote: url });

  test('GET /polls: tv-web knows every poll before its poll_open', async () => {
    await pact
      .addInteraction()
      .given(STATE_LOADED)
      .uponReceiving('a request for every poll')
      .withRequest('GET', '/polls')
      .willRespondWith(200, (b) =>
        b.jsonBody({
          polls: eachLike({
            id: string('poll-half-time'),
            question: string('Who had the better first half?'),
            options: eachLike({ id: string('option-a'), label: string('Lumen Bay Lanterns') }),
            duration_ms: integer(30000),
          }),
        }),
      )
      .executeTest(async (server) => {
        const api = createApi(settings(server.url), PAGE_URL, (url, init) => fetch(url, init));
        const polls = await api.getPolls();
        expect(polls).toEqual([
          {
            id: 'poll-half-time',
            question: 'Who had the better first half?',
            options: [{ id: 'option-a', label: 'Lumen Bay Lanterns' }],
            duration_ms: 30000,
          },
        ]);
        const state = reduceGame(initialGameState, { type: 'poll_configs', polls });
        expect(state.pollConfigs['poll-half-time']?.duration_ms).toBe(30000);
        expect(parsePollsResponse({ polls: [{ id: 'x' }] })).toEqual([]); // a poll it cannot read is left out
      });
  });

  test('GET /time: tv-web syncs its server clock', async () => {
    await pact
      .addInteraction()
      .given(STATE_LOADED)
      .uponReceiving('a request for the server time')
      .withRequest('GET', '/time')
      .willRespondWith(200, (b) =>
        b.jsonBody({ virtual_ms: integer(0), running: boolean(false), mode: string('manual') }),
      )
      .executeTest(async (server) => {
        const api = createApi(settings(server.url), PAGE_URL, (url, init) => fetch(url, init));
        expect(await api.getTime()).toEqual({ virtual_ms: 0, running: false, mode: 'manual' });
      });
  });
});
