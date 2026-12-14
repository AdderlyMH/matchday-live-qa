import type { ErrorBody, PollView, VoteAccepted } from '../../src/messages';
import { startLiveSim, startVoteService } from '../helpers/stack';
import type { LiveSimHandle, VoteHandle } from '../helpers/stack';

/** Component tests: a real live-sim and a real vote-service, in-process, on random ports. */
describe('voting', () => {
  let live: LiveSimHandle;
  let votes: VoteHandle;

  beforeEach(async () => {
    live = await startLiveSim();
    votes = await startVoteService(live.url);
  });

  afterEach(async () => {
    await votes.close();
    await live.close();
  });

  async function openPoll(): Promise<void> {
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);
  }

  test('R-01: the poll opens and closes from live-sim events', async () => {
    expect((await votes.poll('poll-1')).state).toBe('not_open');
    await openPoll();
    expect(await votes.poll('poll-1')).toEqual<PollView>({
      id: 'poll-1',
      state: 'open',
      question: 'Who will score next?',
      options: [
        { id: 'option-a', label: 'Lumen Bay Lanterns' },
        { id: 'option-b', label: 'Ironvale Foxes' },
        { id: 'option-c', label: 'No more goals' },
      ],
      counts: { 'option-a': 0, 'option-b': 0, 'option-c': 0 },
      total: 0,
      version: 0,
      applied_seq: 2,
    });
    await live.post('/control/advance', { ms: 30_000 });
    await votes.waitForSeq(3);
    expect((await votes.poll('poll-1')).state).toBe('closed');
  });

  test.each(['as_emitted', 'reversed_within_tick'])(
    'R-01, R-04: ad_break_end and poll_open in the same tick (arrival %s): the poll is open once seq 2 is applied',
    async (arrival) => {
      await live.post('/control/advance', { ms: 0, arrival });
      await votes.waitForSeq(2);
      expect(await votes.poll('poll-1')).toMatchObject({ state: 'open', applied_seq: 2 });
    },
  );

  test('R-13: a vote before the poll opens is 409 poll_not_open', async () => {
    const response = await votes.vote<ErrorBody>('poll-1', 'member-a', 'option-a');
    expect(response).toMatchObject({ status: 409, body: { error: 'poll_not_open' } });
  });

  test('R-13: a vote after vote-service has applied poll_close is 409 poll_closed', async () => {
    await openPoll();
    await live.post('/control/advance', { ms: 30_000 });
    await votes.waitForSeq(3);
    const response = await votes.vote<ErrorBody>('poll-1', 'member-a', 'option-a');
    expect(response).toMatchObject({ status: 409, body: { error: 'poll_closed' } });
  });

  test('R-13: an accepted vote is 201 and records the applied seq it was committed at', async () => {
    await openPoll();
    const response = await votes.vote<VoteAccepted>('poll-1', 'member-a', 'option-b');
    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      vote_id: 'vote-000001',
      poll_id: 'poll-1',
      member_id: 'member-a',
      option_id: 'option-b',
      accepted_at_seq: 2,
    });
    expect(await votes.poll('poll-1')).toMatchObject({
      counts: { 'option-a': 0, 'option-b': 1, 'option-c': 0 },
      total: 1,
      version: 1,
    });
  });

  test('R-03: the same Idempotency-Key and payload replays the first response and counts nothing', async () => {
    await openPoll();
    const first = await votes.vote<VoteAccepted>('poll-1', 'member-a', 'option-b', 'key-1');
    const retry = await votes.vote<VoteAccepted>('poll-1', 'member-a', 'option-b', 'key-1');
    expect(retry.status).toBe(200);
    expect(retry.headers.get('idempotent-replay')).toBe('true');
    expect(first.headers.get('idempotent-replay')).toBeNull();
    expect(retry.body).toEqual(first.body);
    expect((await votes.poll('poll-1')).total).toBe(1);
  });

  test('R-03: a replay still answers after the poll has closed', async () => {
    await openPoll();
    const first = await votes.vote('poll-1', 'member-a', 'option-b', 'key-1');
    await live.post('/control/advance', { ms: 30_000 });
    await votes.waitForSeq(3);
    const retry = await votes.vote('poll-1', 'member-a', 'option-b', 'key-1');
    expect(retry).toMatchObject({ status: 200, body: first.body });
  });

  test('R-03: the same key with a different payload is 422 idempotency_key_reuse', async () => {
    await openPoll();
    await votes.vote('poll-1', 'member-a', 'option-b', 'key-1');
    const reuse = await votes.vote<ErrorBody>('poll-1', 'member-a', 'option-c', 'key-1');
    expect(reuse).toMatchObject({ status: 422, body: { error: 'idempotency_key_reuse' } });
    expect((await votes.poll('poll-1')).total).toBe(1);
  });

  test('a second vote by the same member with another key is 409 already_voted, and the first vote wins', async () => {
    await openPoll();
    await votes.vote('poll-1', 'member-a', 'option-b', 'key-1');
    const again = await votes.vote<ErrorBody>('poll-1', 'member-a', 'option-a', 'key-2');
    expect(again).toMatchObject({
      status: 409,
      body: { error: 'already_voted', option_id: 'option-b' },
    });
    expect((await votes.poll('poll-1')).counts).toEqual({
      'option-a': 0,
      'option-b': 1,
      'option-c': 0,
    });
  });

  test('an option the poll does not have is 422 unknown_option', async () => {
    await openPoll();
    const response = await votes.vote<ErrorBody>('poll-1', 'member-a', 'option-z');
    expect(response).toMatchObject({
      status: 422,
      body: { error: 'unknown_option', details: { option_id: 'option-z' } },
    });
  });

  test('a poll live-sim does not know is 404, for votes and for GET', async () => {
    expect(await votes.vote<ErrorBody>('poll-9', 'member-a', 'option-a')).toMatchObject({
      status: 404,
      body: { error: 'unknown_poll' },
    });
    expect((await votes.get('/polls/poll-9')).status).toBe(404);
  });

  test.each([
    [
      'no Idempotency-Key header',
      null,
      { member_id: 'member-a', option_id: 'option-a' },
      'idempotency-key',
    ],
    [
      'an empty Idempotency-Key',
      '',
      { member_id: 'member-a', option_id: 'option-a' },
      'idempotency-key',
    ],
    [
      'a key with spaces',
      'my key',
      { member_id: 'member-a', option_id: 'option-a' },
      'idempotency-key',
    ],
    ['no member_id', 'k', { option_id: 'option-a' }, 'member_id'],
    ['an extra field', 'k', { member_id: 'm', option_id: 'option-a', weight: 2 }, '(root)'],
    ['a member id with spaces', 'k', { member_id: 'member a', option_id: 'option-a' }, 'member_id'],
  ])('%s is 400 with details', async (_what, key, body, field) => {
    await openPoll();
    const response = await fetch(`${votes.url}/polls/poll-1/votes`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key === null ? {} : { 'idempotency-key': key }),
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
    const error = (await response.json()) as ErrorBody;
    expect(error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: field })]),
    );
  });

  test('a body that is not JSON is 400', async () => {
    const response = await fetch(`${votes.url}/polls/poll-1/votes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'k' },
      body: '{"member_id":',
    });
    expect(response.status).toBe(400);
  });

  test('GET /health reports the live-sim link and applied_seq', async () => {
    await openPoll();
    expect((await votes.get('/health')).body).toEqual({
      status: 'ok',
      live_sim: 'connected',
      applied_seq: 2,
    });
  });
});

describe('when live-sim is unreachable', () => {
  test('a poll vote-service has never seen is 503 live_sim_unavailable, and /health says connecting', async () => {
    const live = await startLiveSim();
    const votes = await startVoteService(live.url);
    try {
      await live.close();
      await votes.scheduler.whenScheduled(); // the link noticed the drop
      expect(await votes.get('/polls/poll-1')).toMatchObject({
        status: 503,
        body: { error: 'live_sim_unavailable' },
      });
      expect(await votes.vote('poll-1', 'member-a', 'option-a')).toMatchObject({ status: 503 });
      expect((await votes.get('/health')).body).toMatchObject({ live_sim: 'connecting' });
    } finally {
      await votes.close();
    }
  });
});
