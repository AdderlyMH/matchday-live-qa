/**
 * vote-service's contract with live-sim (contracts/pacts/vote-service-live-sim.json,
 * ADR 0013 phase 5B). vote-service follows live-sim as a client: every
 * message it relies on from GET /live (the snapshot, the snapshot with reset,
 * resumed, and every event envelope: poll_open and poll_close it applies, the
 * other eight types it only counts) and the one HTTP read it makes
 * (GET /polls/:id, found and not found) go through its REAL LiveSimLink,
 * VoteEngine and HttpPollConfigSource, and each test asserts what vote-service
 * does with them. live-sim's provider test replays every interaction from
 * live-sim's real engine (live-sim/test/contract).
 *
 * Interaction descriptions and provider states are tv-web's where the message
 * is the same (contracts/provider-states.yaml), so a message means the same in
 * every pact. The bodies hold only what vote-service reads
 * (LiveSimMessageSchema and LiveSimPollConfigSchema in src/messages.ts).
 */
import { MatchersV3 } from '@pact-foundation/pact';
import { VoteLedger } from '../../src/domain/ledger';
import { VoteEngine } from '../../src/engine/vote-engine';
import { LiveSimLink } from '../../src/link/live-sim-link';
import { HttpPollConfigSource } from '../../src/link/poll-config-source';
import { MemoryVoteStore } from '../../src/store/memory-store';
import { FakeScheduler } from '../helpers/fake-scheduler';
import { fakeSocketFactory } from '../helpers/fake-socket';
import type { FakeSocket } from '../helpers/fake-socket';
import { freshPact, wire } from './pact';

const { eachLike, integer, regex, string } = MatchersV3;

const pact = freshPact('live-sim');

const STATE_POLL_OPEN = 'the half-time poll of full-match-demo is open';
const STATE_NEW_RUN = 'full-match-demo has a new run and the client was on the previous one';
const STATE_RESUME = 'full-match-demo has emitted events up to the first goal';
const STATE_EVENT = 'full-match-demo emits an event';
const STATE_LOADED = 'full-match-demo is loaded';

const POLL = 'poll-half-time';
const QUESTION = 'Who had the better first half?';
const OPTIONS = [
  { id: 'option-a', label: 'Lumen Bay Lanterns' },
  { id: 'option-b', label: 'Ironvale Foxes' },
  { id: 'option-c', label: 'Even' },
];
/** Nothing listens here: a message test that reached for live-sim over HTTP would fail. */
const NO_LIVE_SIM = 'http://127.0.0.1:9';

/** vote-service as create.ts wires it, with a fake socket and a scheduler the test steps. */
function follower(liveSimUrl = NO_LIVE_SIM) {
  const scheduler = new FakeScheduler();
  const { factory, sockets } = fakeSocketFactory();
  const ledger = new VoteLedger(new MemoryVoteStore());
  ledger.load();
  const engine = new VoteEngine(ledger, new HttpPollConfigSource(liveSimUrl));
  const heard: string[] = [];
  engine.attach({
    pollState: (id) => heard.push(`poll_state:${id}:${engine.state(id)}`),
    pollClosed: (id) => heard.push(`poll_closed:${id}`),
    voteAccepted: (id) => heard.push(`vote:${id}`),
    newRun: () => heard.push('new_run'),
  });
  const link = new LiveSimLink({ liveSimUrl, handler: engine, scheduler, socketFactory: factory });
  const socket = (): FakeSocket => sockets.at(-1)!;
  /** Starts the link and syncs it from a snapshot (a fixture, not part of the pact). */
  async function syncedAt(lastSeq: number, poll: { id: string | null; state: string }, run = 1) {
    link.start();
    socket().open();
    socket().send({
      type: 'snapshot',
      snapshot: {
        run,
        last_seq: lastSeq,
        poll: {
          id: poll.id,
          question: poll.id ? QUESTION : null,
          options: poll.id ? OPTIONS : [],
          state: poll.state,
        },
      },
    });
    await link.idle();
    heard.length = 0;
  }
  /** Sends one message on the current socket and waits until the link has handled it. */
  async function receive(text: string) {
    socket().send(text);
    await link.idle();
  }
  return { scheduler, sockets, engine, link, heard, socket, syncedAt, receive };
}

describe('vote-service consumes live-sim GET /live', () => {
  test('a snapshot with a poll open: vote-service learns the poll, opens it and syncs to last_seq', async () => {
    await pact
      .addAsynchronousInteraction()
      .given(STATE_POLL_OPEN)
      .expectsToReceive('a snapshot with the half-time poll open', (b) =>
        b.withJSONContent({
          type: 'snapshot',
          snapshot: {
            run: integer(1),
            last_seq: integer(6),
            poll: {
              id: string(POLL),
              question: string(QUESTION),
              options: eachLike({ id: string('option-a'), label: string('Lumen Bay Lanterns') }),
              state: 'open', // vote-service branches on it
            },
          },
        }),
      )
      .executeTest(async (m) => {
        const f = follower();
        f.link.start();
        f.socket().open();
        await f.receive(wire(m.contents.content));
        expect(f.link.status).toBe('connected');
        expect(f.link.appliedSeq).toBe(6);
        expect(f.link.run).toBe(1);
        expect(f.engine.state(POLL)).toBe('open');
        expect(f.heard).toEqual([`poll_state:${POLL}:open`]);
        f.link.stop();
      });
  });

  test('a snapshot with reset: vote-service drops every poll and vote of the old run', async () => {
    await pact
      .addAsynchronousInteraction()
      .given(STATE_NEW_RUN)
      .expectsToReceive('a snapshot with reset after a new run', (b) =>
        b.withJSONContent({
          type: 'snapshot',
          reset: true,
          snapshot: {
            run: integer(2),
            last_seq: integer(0),
            poll: { id: null, question: null, options: [], state: 'none' },
          },
        }),
      )
      .executeTest(async (m) => {
        const f = follower();
        await f.syncedAt(6, { id: POLL, state: 'open' });
        const vote = await f.engine.vote(POLL, 'member-a.poll-half-time.1', {
          member_id: 'member-a',
          option_id: 'option-a',
        });
        expect(vote.kind).toBe('accepted');
        f.socket().drop(1006);
        await f.link.idle();
        f.scheduler.runNext(); // reconnect after the backoff
        expect(f.socket().url).toBe('ws://127.0.0.1:9/live?since=6&run=1');
        f.socket().open();
        await f.receive(wire(m.contents.content));
        expect(f.heard).toContain('new_run');
        expect(f.engine.votes()).toEqual([]);
        expect(f.engine.pollIds()).toEqual([]);
        expect(f.link.run).toBe(2);
        expect(f.link.appliedSeq).toBe(0);
        expect(f.link.status).toBe('connected');
        f.link.stop();
      });
  });

  test('resumed: vote-service keeps its polls and votes and applies the events that follow', async () => {
    await pact
      .addAsynchronousInteraction()
      .given(STATE_RESUME)
      .expectsToReceive('a resume on the same run', (b) =>
        b.withJSONContent({ type: 'resumed', from_seq: integer(1), run: integer(1) }),
      )
      .executeTest(async (m) => {
        const f = follower();
        await f.syncedAt(1, { id: POLL, state: 'none' });
        f.socket().drop(1006);
        await f.link.idle();
        f.scheduler.runNext();
        expect(f.socket().url).toBe('ws://127.0.0.1:9/live?since=1&run=1');
        f.socket().open();
        await f.receive(wire(m.contents.content));
        expect(f.link.status).toBe('connected');
        expect(f.heard).toEqual([]); // no new run
        expect(f.engine.pollIds()).toEqual([POLL]);
        await f.receive(
          wire({
            type: 'event',
            event: { id: 'evt-0002', seq: 2, at: 754_000, type: 'goal', payload: { team: 'home' } },
          }),
        );
        expect(f.link.appliedSeq).toBe(2);
        f.link.stop();
      });
  });

  interface EventCase {
    type: string;
    seq: number;
    at: number;
    /** The payload fields vote-service reads; an empty object for the types it only counts. */
    payload: Record<string, unknown>;
    /** The poll as the snapshot before the event left it. */
    pollBefore: string;
    then: (f: ReturnType<typeof follower>) => void;
  }

  const counted =
    (pollState: 'not_open' | 'open') =>
    (f: ReturnType<typeof follower>): void => {
      // Applied in seq order and otherwise ignored: no poll changes, nobody is told (R-08).
      expect(f.engine.state(POLL)).toBe(pollState);
      expect(f.heard).toEqual([]);
    };

  const EVENTS: EventCase[] = [
    {
      type: 'match_start',
      seq: 1,
      at: 0,
      payload: {},
      pollBefore: 'none',
      then: counted('not_open'),
    },
    {
      type: 'goal',
      seq: 2,
      at: 754_000,
      payload: {},
      pollBefore: 'none',
      then: counted('not_open'),
    },
    {
      type: 'half_time',
      seq: 3,
      at: 2_700_000,
      payload: {},
      pollBefore: 'none',
      then: counted('not_open'),
    },
    {
      type: 'ad_break_start',
      seq: 4,
      at: 2_700_000,
      payload: {},
      pollBefore: 'none',
      then: counted('not_open'),
    },
    {
      type: 'ad_break_end',
      seq: 5,
      at: 2_760_000,
      payload: {},
      pollBefore: 'none',
      then: counted('not_open'),
    },
    {
      type: 'poll_open',
      seq: 6,
      at: 2_760_000,
      payload: { poll_id: string(POLL) },
      pollBefore: 'none',
      then: (f) => {
        expect(f.engine.state(POLL)).toBe('open');
        expect(f.heard).toEqual([`poll_state:${POLL}:open`]);
      },
    },
    {
      type: 'poll_close',
      seq: 7,
      at: 2_790_000,
      payload: { poll_id: string(POLL) },
      pollBefore: 'open',
      then: (f) => {
        expect(f.engine.state(POLL)).toBe('closed');
        expect(f.heard).toEqual([`poll_closed:${POLL}`]);
      },
    },
    {
      type: 'match_resume',
      seq: 8,
      at: 3_600_000,
      payload: {},
      pollBefore: 'closed',
      then: (f) => expect(f.engine.state(POLL)).toBe('closed'),
    },
    {
      type: 'match_end',
      seq: 10,
      at: 6_300_000,
      payload: {},
      pollBefore: 'closed',
      then: (f) => expect(f.engine.state(POLL)).toBe('closed'),
    },
    {
      type: 'flag_change',
      seq: 11,
      at: 6_300_000,
      payload: {},
      pollBefore: 'closed',
      then: (f) => expect(f.engine.state(POLL)).toBe('closed'),
    },
  ];

  test.each(EVENTS.map((e) => [e.type, e] as const))(
    'a %s event: vote-service applies it in seq order',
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
              type, // vote-service switches on it
              // Required: a message without a payload object is unreadable, and the seq after it would never apply.
              payload: c.payload,
            },
          }),
        )
        .executeTest(async (m) => {
          const f = follower();
          await f.syncedAt(c.seq - 1, { id: POLL, state: c.pollBefore });
          await f.receive(wire(m.contents.content));
          expect(f.link.appliedSeq).toBe(c.seq);
          c.then(f);
          f.link.stop();
        });
    },
  );
});

describe('vote-service consumes live-sim HTTP', () => {
  test('GET /polls/:id: a poll vote-service has not seen is learned with its state as far as vote-service has applied', async () => {
    await pact
      .addInteraction()
      .given(STATE_POLL_OPEN)
      .uponReceiving('a request for the half-time poll')
      .withRequest('GET', `/polls/${POLL}`)
      .willRespondWith(200, (b) =>
        b.jsonBody({
          id: string(POLL),
          question: string(QUESTION),
          options: eachLike({ id: string('option-a'), label: string('Lumen Bay Lanterns') }),
          run: integer(1),
          // Read as one of the three lifecycle states (PollStateSchema).
          state: regex('^(not_open|open|closed)$', 'open'),
          // The lifecycle vote-service applies comes from these two (R-13).
          opened_seq: integer(6),
          closed_seq: null,
        }),
      )
      .executeTest(async (server) => {
        const f = follower(server.url);
        await f.syncedAt(6, { id: null, state: 'none' });
        const view = await f.engine.pollView(POLL);
        expect(view).toMatchObject({
          id: POLL,
          state: 'open',
          question: QUESTION,
          options: [{ id: 'option-a', label: 'Lumen Bay Lanterns' }],
          applied_seq: 6,
        });
        f.link.stop();
      });
  });

  test('GET /polls/:id 404: a vote for a poll live-sim does not know is refused as unknown_poll', async () => {
    await pact
      .addInteraction()
      .given(STATE_LOADED)
      .uponReceiving('a request for a poll live-sim does not know')
      .withRequest('GET', '/polls/no-such-poll')
      .willRespondWith(404)
      .executeTest(async (server) => {
        const f = follower(server.url);
        await f.syncedAt(0, { id: null, state: 'none' });
        const outcome = await f.engine.vote('no-such-poll', 'member-a.no-such-poll.1', {
          member_id: 'member-a',
          option_id: 'option-a',
        });
        expect(outcome).toEqual({ kind: 'rejected', status: 404, body: { error: 'unknown_poll' } });
        f.link.stop();
      });
  });
});
