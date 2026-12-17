/**
 * @jest-environment node
 */
/**
 * tv-web's contract with vote-service (contracts/pacts/tv-web-vote-service.json).
 * Every message tv-web handles from vote-service GET /live (tally_snapshot,
 * poll_state, tally) goes through its real decoder and tally reducer, and the
 * vote POST goes through its real API and vote flow, for each answer tv-web
 * acts on: 201 counted, 200 idempotent replay, 409 already_voted, 409
 * poll_closed. `final` on the last tally is not here: tv-web does not read it
 * (vote-service's own examples check it, ADR 0013).
 */
import { MatchersV3 } from '@pact-foundation/pact';
import { createApi } from '../../src/app/api';
import { parseVoteMessage } from '../../src/logic/messages';
import { reduceTallies } from '../../src/logic/vote-client';
import type { TallyState } from '../../src/logic/vote-client';
import { VoteFlow } from '../../src/logic/vote-flow';
import type { VoteStatus } from '../../src/logic/vote-flow';
import { FakeScheduler } from '../helpers/fake-scheduler';
import { freshPact, wire } from './pact';

const { eachLike, integer, like, string } = MatchersV3;

const pact = freshPact('vote-service');
const PAGE_URL = 'http://tv.test/';

const VOTED = {
  member_id: 'member-a',
  option_id: 'option-a',
  idempotency_key: 'member-a.poll-1.0f3c9a7e',
};

function tallies(data: string, before: TallyState = {}): TallyState {
  const message = parseVoteMessage(data);
  if (!message) throw new Error(`tv-web could not read ${data}`);
  return reduceTallies(before, message);
}

const OPEN_POLL_1: TallyState = {
  'poll-1': { pollId: 'poll-1', state: 'open', counts: { 'option-a': 0 }, total: 0, version: 0 },
};

describe('tv-web consumes vote-service GET /live', () => {
  test('tally_snapshot: tv-web replaces its tallies with every poll it lists', async () => {
    await pact
      .addAsynchronousInteraction()
      .given('poll-1 is open and a member voted', VOTED)
      .expectsToReceive('a tally snapshot with one open poll', (b) =>
        b.withJSONContent({
          type: 'tally_snapshot',
          polls: eachLike({
            poll_id: string('poll-1'),
            state: MatchersV3.equal('open'), // tv-web orders states: not_open < open < closed
            counts: like({ 'option-a': 1 }),
            total: integer(1),
            version: integer(1),
          }),
        }),
      )
      .executeTest((m) => {
        const stale: TallyState = {
          'poll-0': { pollId: 'poll-0', state: 'closed', counts: {}, total: 9, version: 9 },
        };
        expect(tallies(wire(m.contents.content), stale)).toEqual({
          'poll-1': {
            pollId: 'poll-1',
            state: 'open',
            counts: { 'option-a': 1 },
            total: 1,
            version: 1,
          },
        });
        return Promise.resolve();
      });
  });

  test('poll_state open: tv-web marks the poll open', async () => {
    await pact
      .addAsynchronousInteraction()
      .given('poll-1 opens')
      .expectsToReceive('a poll_state that opens poll-1', (b) =>
        b.withJSONContent({
          type: 'poll_state',
          poll_id: string('poll-1'),
          state: 'open',
          version: integer(0),
        }),
      )
      .executeTest((m) => {
        expect(tallies(wire(m.contents.content))['poll-1']).toMatchObject({
          state: 'open',
          version: 0,
        });
        return Promise.resolve();
      });
  });

  test('poll_state closed: tv-web marks the poll closed and keeps its counts', async () => {
    await pact
      .addAsynchronousInteraction()
      .given('poll-1 closes after a vote', { option_id: 'option-a' })
      .expectsToReceive('a poll_state that closes poll-1', (b) =>
        b.withJSONContent({
          type: 'poll_state',
          poll_id: string('poll-1'),
          state: 'closed',
          version: integer(1),
        }),
      )
      .executeTest((m) => {
        const before: TallyState = {
          'poll-1': {
            pollId: 'poll-1',
            state: 'open',
            counts: { 'option-a': 1 },
            total: 1,
            version: 1,
          },
        };
        expect(tallies(wire(m.contents.content), before)['poll-1']).toEqual({
          pollId: 'poll-1',
          state: 'closed',
          counts: { 'option-a': 1 },
          total: 1,
          version: 1,
        });
        return Promise.resolve();
      });
  });

  test('tally: tv-web shows the new counts, and keeps a higher version it already has', async () => {
    await pact
      .addAsynchronousInteraction()
      .given('a vote is accepted in poll-1', { option_id: 'option-a' })
      .expectsToReceive('a tally after a vote', (b) =>
        b.withJSONContent({
          type: 'tally',
          poll_id: string('poll-1'),
          counts: like({ 'option-a': 1 }),
          total: integer(1),
          version: integer(1),
        }),
      )
      .executeTest((m) => {
        const data = wire(m.contents.content);
        expect(tallies(data, OPEN_POLL_1)['poll-1']).toEqual({
          pollId: 'poll-1',
          state: 'open',
          counts: { 'option-a': 1 },
          total: 1,
          version: 1,
        });
        const newer: TallyState = { 'poll-1': { ...OPEN_POLL_1['poll-1']!, version: 5, total: 5 } };
        expect(tallies(data, newer)).toBe(newer); // stale tally dropped (R-04)
        return Promise.resolve();
      });
  });
});

describe('tv-web consumes vote-service POST /polls/:id/votes', () => {
  /** Sends one vote through tv-web's real API and vote flow; resolves with the flow's final status. */
  function vote(url: string, key: string, option: string): Promise<VoteStatus> {
    const api = createApi({ member: 'member-a', live: url, vote: url }, PAGE_URL, (u, init) =>
      fetch(u, init),
    );
    return new Promise((resolve) => {
      const flow = new VoteFlow({
        pollId: 'poll-1',
        memberId: 'member-a',
        send: api.sendVote,
        scheduler: new FakeScheduler(),
        newKey: () => key,
        onChange: (status) => {
          if (status.kind !== 'sending') resolve(status);
        },
      });
      flow.vote(option);
    });
  }

  const request = (key: string, option: string) => ({
    headers: { 'Idempotency-Key': key, 'content-type': 'application/json' },
    body: { member_id: 'member-a', option_id: option },
  });

  test('201: the vote is counted; tv-web shows Voted', async () => {
    await pact
      .addInteraction()
      .given('poll-1 is open')
      .uponReceiving('a vote that is counted')
      .withRequest('POST', '/polls/poll-1/votes', (b) => {
        const r = request(VOTED.idempotency_key, 'option-a');
        b.headers(r.headers).jsonBody(r.body);
      })
      .willRespondWith(201, (b) => b.jsonBody({ option_id: string('option-a') }))
      .executeTest(async (server) => {
        expect(await vote(server.url, VOTED.idempotency_key, 'option-a')).toEqual({
          kind: 'voted',
          optionId: 'option-a',
        });
      });
  });

  test('200: the same key again (a retry after a lost answer) is the idempotent replay; tv-web shows Voted', async () => {
    await pact
      .addInteraction()
      .given('poll-1 is open and a member voted', VOTED)
      .uponReceiving('the same vote again with the same key')
      .withRequest('POST', '/polls/poll-1/votes', (b) => {
        const r = request(VOTED.idempotency_key, 'option-a');
        b.headers(r.headers).jsonBody(r.body);
      })
      .willRespondWith(200, (b) => b.jsonBody({ option_id: string('option-a') }))
      .executeTest(async (server) => {
        expect(await vote(server.url, VOTED.idempotency_key, 'option-a')).toEqual({
          kind: 'voted',
          optionId: 'option-a',
        });
      });
  });

  test('409 already_voted: tv-web shows the first vote, not the new one', async () => {
    const key = 'member-a.poll-1.5b21d4c8';
    await pact
      .addInteraction()
      .given('poll-1 is open and a member voted', VOTED)
      .uponReceiving('a second vote from a member who already voted')
      .withRequest('POST', '/polls/poll-1/votes', (b) => {
        const r = request(key, 'option-b');
        b.headers(r.headers).jsonBody(r.body);
      })
      .willRespondWith(409, (b) =>
        b.jsonBody({ error: 'already_voted', option_id: string('option-a') }),
      )
      .executeTest(async (server) => {
        expect(await vote(server.url, key, 'option-b')).toEqual({
          kind: 'already_voted',
          optionId: 'option-a',
        });
      });
  });

  test('409 poll_closed: the vote was not counted; tv-web says so and does not retry', async () => {
    const key = 'member-a.poll-1.77d0e2a1';
    await pact
      .addInteraction()
      .given('poll-1 is closed')
      .uponReceiving('a vote after the poll closed')
      .withRequest('POST', '/polls/poll-1/votes', (b) => {
        const r = request(key, 'option-b');
        b.headers(r.headers).jsonBody(r.body);
      })
      .willRespondWith(409, (b) => b.jsonBody({ error: 'poll_closed' }))
      .executeTest(async (server) => {
        expect(await vote(server.url, key, 'option-b')).toEqual({
          kind: 'poll_closed',
          optionId: 'option-b',
        });
      });
  });
});
