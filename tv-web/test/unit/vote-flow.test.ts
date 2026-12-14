import { MAX_VOTE_ATTEMPTS, VoteFlow, voteStatusText } from '../../src/logic/vote-flow';
import type { SendVote, VoteRequest, VoteResponse, VoteStatus } from '../../src/logic/vote-flow';
import { FakeScheduler } from '../helpers/fake-scheduler';

interface Pending {
  request: VoteRequest;
  resolve: (r: VoteResponse) => void;
  reject: (e: Error) => void;
}

/** A vote endpoint the test answers by hand, one request at a time. */
function fakeEndpoint() {
  const requests: Pending[] = [];
  const send: SendVote = (request) =>
    new Promise((resolve, reject) => requests.push({ request, resolve, reject }));
  return {
    send,
    requests,
    last(): Pending {
      const r = requests.at(-1);
      if (!r) throw new Error('no request sent');
      return r;
    },
  };
}

const accepted = (optionId: string) => ({
  vote_id: 'v1',
  poll_id: 'poll-1',
  member_id: 'member-a',
  option_id: optionId,
  accepted_at_seq: 2,
});

/** Lets the flow's promise callbacks run (a resolved promise, not a timer). */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function setup() {
  const endpoint = fakeEndpoint();
  const scheduler = new FakeScheduler();
  const statuses: VoteStatus[] = [];
  let keys = 0;
  const flow = new VoteFlow({
    pollId: 'poll-1',
    memberId: 'member-a',
    send: endpoint.send,
    scheduler,
    newKey: () => `key-${++keys}`,
    onChange: (s) => statuses.push(s),
  });
  return { flow, endpoint, scheduler, statuses, keysMade: () => keys };
}

describe('vote-flow', () => {
  test('R-03: sends member, option and an Idempotency-Key; "Vote sent" then "Voted" on 201', async () => {
    const { flow, endpoint, statuses } = setup();
    expect(flow.vote('option-b')).toBe(true);
    expect(flow.status).toEqual({ kind: 'sending', optionId: 'option-b', attempt: 1 });
    expect(voteStatusText(flow.status)).toBe('Vote sent');
    expect(endpoint.last().request).toEqual({
      pollId: 'poll-1',
      memberId: 'member-a',
      optionId: 'option-b',
      idempotencyKey: 'key-1',
    });
    endpoint.last().resolve({ status: 201, body: accepted('option-b') });
    await settle();
    expect(flow.status).toEqual({ kind: 'voted', optionId: 'option-b' });
    expect(voteStatusText(flow.status)).toBe('Voted');
    expect(statuses.map((s) => s.kind)).toEqual(['sending', 'voted']);
  });

  test('R-03: a 200 idempotent replay also means "Voted"', async () => {
    const { flow, endpoint } = setup();
    flow.vote('option-a');
    endpoint.last().resolve({ status: 200, body: accepted('option-a') });
    await settle();
    expect(flow.status).toEqual({ kind: 'voted', optionId: 'option-a' });
  });

  test('R-03: a network error retries with the SAME key, with backoff, then "Voted" on the replay', async () => {
    const { flow, endpoint, scheduler, keysMade } = setup();
    flow.vote('option-b');
    endpoint.last().reject(new TypeError('Failed to fetch'));
    await settle();
    expect(flow.status).toEqual({ kind: 'sending', optionId: 'option-b', attempt: 1 });
    expect(scheduler.delays).toEqual([250]);
    scheduler.advance(250);
    expect(endpoint.requests).toHaveLength(2);
    expect(flow.status).toMatchObject({ kind: 'sending', attempt: 2 });
    endpoint.last().resolve({ status: 503, body: { error: 'injected_failure' } });
    await settle();
    expect(scheduler.delays).toEqual([500]);
    scheduler.advance(500);
    endpoint.last().resolve({ status: 200, body: accepted('option-b') });
    await settle();
    expect(flow.status).toEqual({ kind: 'voted', optionId: 'option-b' });
    expect(new Set(endpoint.requests.map((r) => r.request.idempotencyKey))).toEqual(
      new Set(['key-1']),
    );
    expect(keysMade()).toBe(1);
  });

  test(`R-03: after ${MAX_VOTE_ATTEMPTS} failed attempts it stops: "Could not send vote"`, async () => {
    const { flow, endpoint, scheduler } = setup();
    flow.vote('option-c');
    for (let attempt = 1; attempt <= MAX_VOTE_ATTEMPTS; attempt += 1) {
      endpoint.last().resolve({ status: 500, body: {} });
      await settle();
      scheduler.advance(10_000);
    }
    expect(endpoint.requests).toHaveLength(MAX_VOTE_ATTEMPTS);
    expect(scheduler.history).toEqual([250, 500, 1000, 2000]);
    expect(flow.status).toEqual({ kind: 'failed', optionId: 'option-c' });
    expect(voteStatusText(flow.status)).toBe('Could not send vote');
  });

  test('R-03: after failing, pressing the same option again retries with the same key; another option is refused', async () => {
    const { flow, endpoint, scheduler } = setup();
    flow.vote('option-c');
    for (let attempt = 1; attempt <= MAX_VOTE_ATTEMPTS; attempt += 1) {
      endpoint.last().reject(new Error('offline'));
      await settle();
      scheduler.advance(10_000);
    }
    expect(flow.vote('option-a')).toBe(false);
    expect(flow.vote('option-c')).toBe(true);
    expect(endpoint.last().request.idempotencyKey).toBe('key-1');
    expect(endpoint.last().request.optionId).toBe('option-c');
  });

  test('R-03: never sends a second vote for another option while sending or once voted', async () => {
    const { flow, endpoint } = setup();
    flow.vote('option-a');
    expect(flow.vote('option-b')).toBe(false);
    expect(flow.vote('option-a')).toBe(false);
    endpoint.last().resolve({ status: 201, body: accepted('option-a') });
    await settle();
    expect(flow.vote('option-b')).toBe(false);
    expect(endpoint.requests).toHaveLength(1);
  });

  test('R-03: 409 already_voted shows the option they voted for', async () => {
    const { flow, endpoint } = setup();
    flow.vote('option-b');
    endpoint
      .last()
      .resolve({ status: 409, body: { error: 'already_voted', option_id: 'option-a' } });
    await settle();
    expect(flow.status).toEqual({ kind: 'already_voted', optionId: 'option-a' });
    expect(voteStatusText(flow.status, (id) => (id === 'option-a' ? 'Lumen Bay' : id))).toBe(
      'Already voted: Lumen Bay',
    );
    expect(flow.vote('option-c')).toBe(false);
  });

  test('R-13: 409 poll_closed is final and not counted', async () => {
    const { flow, endpoint, scheduler } = setup();
    flow.vote('option-b');
    endpoint.last().resolve({ status: 409, body: { error: 'poll_closed' } });
    await settle();
    expect(flow.status).toEqual({ kind: 'poll_closed', optionId: 'option-b' });
    expect(voteStatusText(flow.status)).toBe('Poll closed: vote not counted');
    expect(scheduler.pending).toBe(0);
    expect(flow.vote('option-b')).toBe(false);
  });

  test('R-01: 409 poll_not_open (vote-service has not applied poll_open yet) is retried with the same key', async () => {
    const { flow, endpoint, scheduler } = setup();
    flow.vote('option-b');
    endpoint.last().resolve({ status: 409, body: { error: 'poll_not_open' } });
    await settle();
    scheduler.advance(250);
    expect(endpoint.requests).toHaveLength(2);
    expect(endpoint.last().request.idempotencyKey).toBe('key-1');
  });

  test.each([
    [422, { error: 'unknown_option' }],
    [400, { error: 'invalid body' }],
    [404, { error: 'unknown_poll' }],
    [409, { error: 'something_new' }],
    [418, 'teapot'],
  ])('a %i answer that retrying cannot fix fails at once', async (status, body) => {
    const { flow, endpoint, scheduler } = setup();
    flow.vote('option-b');
    endpoint.last().resolve({ status, body });
    await settle();
    expect(flow.status).toEqual({ kind: 'failed', optionId: 'option-b' });
    expect(scheduler.pending).toBe(0);
  });

  test('a 409 already_voted with no option id still reads well', () => {
    expect(voteStatusText({ kind: 'already_voted', optionId: null })).toBe('Already voted');
    expect(voteStatusText({ kind: 'idle' })).toBe('');
  });

  test('R-06: the kill switch refuses new votes and cancels a scheduled retry', async () => {
    const { flow, endpoint, scheduler } = setup();
    flow.setEnabled(false);
    expect(flow.vote('option-a')).toBe(false);
    flow.setEnabled(true);
    flow.vote('option-a');
    endpoint.last().reject(new Error('offline'));
    await settle();
    expect(scheduler.pending).toBe(1);
    flow.setEnabled(false);
    expect(scheduler.pending).toBe(0);
    expect(flow.status).toEqual({ kind: 'failed', optionId: 'option-a' });
    flow.setEnabled(false); // no-op
    expect(endpoint.requests).toHaveLength(1);
  });

  test('R-13: a response that arrives after the kill switch still sets the outcome (the server decides)', async () => {
    const { flow, endpoint } = setup();
    flow.vote('option-a');
    flow.setEnabled(false);
    endpoint.last().resolve({ status: 201, body: accepted('option-a') });
    await settle();
    expect(flow.status).toEqual({ kind: 'voted', optionId: 'option-a' });
  });

  test('dispose cancels a scheduled retry', async () => {
    const { flow, endpoint, scheduler } = setup();
    flow.vote('option-a');
    endpoint.last().reject(new Error('offline'));
    await settle();
    expect(scheduler.pending).toBe(1);
    flow.dispose();
    expect(scheduler.pending).toBe(0);
    expect(flow.vote('option-a')).toBe(false);
  });

  test('dispose ignores the answer to a request still in flight', async () => {
    const { flow, endpoint, statuses } = setup();
    flow.vote('option-a');
    flow.dispose();
    const seen = statuses.length;
    endpoint.last().resolve({ status: 201, body: accepted('option-a') });
    await settle();
    expect(statuses).toHaveLength(seen);
    expect(flow.status.kind).toBe('sending');
  });
});
