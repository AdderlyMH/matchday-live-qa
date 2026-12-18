import { interpret, VoteProtocolClient } from '../src/protocol/vote-protocol-client';
import type { VoteTry } from '../src/protocol/vote-protocol-client';
import { dropConnection, FakeHttpServer, hang, json } from './support/fakes';

const ACCEPTED = {
  vote_id: 'vote-000001',
  poll_id: 'poll-1',
  member_id: 'member-a',
  option_id: 'option-b',
  accepted_at_seq: 2,
};
const REQUEST = { pollId: 'poll-1', memberId: 'member-a', optionId: 'option-b' };

let server: FakeHttpServer;
let keys: number;

beforeEach(async () => {
  server = await FakeHttpServer.start();
  keys = 0;
});

afterEach(async () => {
  await server.close();
});

function client(
  overrides: { maxTries?: number; requestTimeoutMs?: number } = {},
): VoteProtocolClient {
  return new VoteProtocolClient({
    url: server.url,
    requestTimeoutMs: overrides.requestTimeoutMs ?? 2_000,
    maxTries: overrides.maxTries ?? 3,
    backoff: { initialMs: 1, maxMs: 2 },
    newKey: () => `key-${(keys += 1)}`,
  });
}

describe('VoteProtocolClient: answers', () => {
  test('201 is accepted; the request carries the key, the body and the poll in the path', async () => {
    server.script(json(201, ACCEPTED));
    const result = await client().vote(REQUEST);
    expect(result.outcome).toEqual({ kind: 'accepted', vote: ACCEPTED, replay: false });
    expect(result.key).toBe('key-1');
    expect(result.tries).toEqual([
      expect.objectContaining({ n: 1, status: 201, replay: false, error: null }),
    ]);
    expect(server.requests[0]).toMatchObject({
      method: 'POST',
      url: '/polls/poll-1/votes',
      body: JSON.stringify({ member_id: 'member-a', option_id: 'option-b' }),
      headers: expect.objectContaining({ 'idempotency-key': 'key-1' }),
    });
  });

  test('409 already_voted carries the first option; 409 poll_closed is not counted', async () => {
    server.script(
      json(409, { error: 'already_voted', option_id: 'option-c' }),
      json(409, { error: 'poll_closed' }),
    );
    const c = client();
    expect((await c.vote(REQUEST)).outcome).toEqual({
      kind: 'already_voted',
      optionId: 'option-c',
    });
    expect((await c.vote(REQUEST)).outcome).toEqual({ kind: 'poll_closed' });
    expect(server.requests).toHaveLength(2);
  });

  test('another 4xx is an answer, not retried', async () => {
    server.script(json(422, { error: 'unknown_option', details: { option_id: 'x' } }));
    const result = await client().vote(REQUEST);
    expect(result.outcome).toEqual({ kind: 'rejected', status: 422, error: 'unknown_option' });
    expect(server.requests).toHaveLength(1);
  });
});

describe('VoteProtocolClient: retries keep the key', () => {
  test('a dropped connection, then a 503, then a 200 replay: three tries, one key', async () => {
    server.script(
      dropConnection,
      json(503, { error: 'injected_failure' }),
      json(200, ACCEPTED, { 'idempotent-replay': 'true' }),
    );
    const seen: VoteTry[] = [];
    const result = await client().vote(REQUEST, {
      beforeRetry: (failed) => {
        seen.push(failed);
        return Promise.resolve();
      },
    });
    expect(result.outcome).toEqual({ kind: 'accepted', vote: ACCEPTED, replay: true });
    expect(result.tries.map((t) => t.error ?? t.status)).toEqual([
      expect.stringMatching(/^network:/),
      'http-503',
      200,
    ]);
    expect(result.tries[2]?.replay).toBe(true);
    expect(seen.map((t) => t.n)).toEqual([1, 2]);
    expect(server.requests.map((r) => r.headers['idempotency-key'])).toEqual([
      'key-1',
      'key-1',
      'key-1',
    ]);
  });

  test('a try with no answer within the timeout is a timeout, and is retried', async () => {
    server.script(hang, json(201, ACCEPTED));
    const result = await client({ requestTimeoutMs: 100 }).vote(REQUEST);
    expect(result.tries.map((t) => t.error ?? t.status)).toEqual(['timeout', 201]);
    expect(result.outcome.kind).toBe('accepted');
  });

  test('gives up after maxTries with the last error', async () => {
    server.always(json(503, { error: 'live_sim_unavailable' }));
    const result = await client({ maxTries: 2 }).vote(REQUEST);
    expect(result.outcome).toEqual({ kind: 'gave_up', lastError: 'http-503' });
    expect(result.tries).toHaveLength(2);
  });

  test('a given key continues an earlier attempt', async () => {
    server.script(json(200, ACCEPTED, { 'idempotent-replay': 'true' }));
    const result = await client().vote(REQUEST, { key: 'earlier-key' });
    expect(result.key).toBe('earlier-key');
    expect(server.requests[0]?.headers['idempotency-key']).toBe('earlier-key');
  });

  test('every attempt gets its own key', async () => {
    server.always(json(201, ACCEPTED));
    const c = client();
    const keysUsed = [(await c.vote(REQUEST)).key, (await c.vote(REQUEST)).key];
    expect(keysUsed).toEqual(['key-1', 'key-2']);
  });

  test('the default key is a UUID', async () => {
    server.script(json(201, ACCEPTED));
    const c = new VoteProtocolClient({
      url: server.url,
      requestTimeoutMs: 2_000,
      maxTries: 1,
      backoff: { initialMs: 0, maxMs: 0 },
    });
    expect((await c.vote(REQUEST)).key).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('interpret: an answer the product rules do not know is never taken as a vote', () => {
  test.each([
    ['a 201 body that is not a vote', 201, false, '{"vote_id":1}'],
    ['a 200 without Idempotent-Replay', 200, false, JSON.stringify(ACCEPTED)],
    ['a body that is not JSON', 201, false, '<html>'],
    ['a 409 with an unknown body', 409, false, '{"nope":1}'],
    ['an empty 400', 400, false, ''],
    ['a 302', 302, false, '{"error":"moved"}'],
  ])('%s is invalid-body', (_name, status, replay, text) => {
    expect(interpret(status, replay, text)).toMatchObject({ done: false, error: 'invalid-body' });
  });
});
