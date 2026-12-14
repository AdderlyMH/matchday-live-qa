/**
 * Smoke suite against a running stack (docker compose): live-sim at
 * LIVE_SIM_URL and vote-service at VOTE_URL, both with their control APIs on.
 * Every wait is a server-side condition (wait-for-seq), never a sleep.
 */
const LIVE_SIM_URL = (process.env.LIVE_SIM_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');
const VOTE_URL = (process.env.VOTE_URL ?? 'http://127.0.0.1:4100').replace(/\/+$/, '');

interface Result<T> {
  status: number;
  body: T;
}

async function call<T = Record<string, unknown>>(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Result<T>> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T };
}

async function waitForSeq(seq: number, minRun: number): Promise<void> {
  const result = await call(VOTE_URL, 'POST', '/control/wait-for-seq', {
    seq,
    min_run: minRun,
    timeout_ms: 10_000,
  });
  if (result.status !== 200) {
    throw new Error(
      `vote-service did not reach seq ${seq} in run ${minRun}: ${JSON.stringify(result.body)}`,
    );
  }
}

describe('smoke: live-sim + vote-service stack', () => {
  test('both services are up, and vote-service follows live-sim', async () => {
    expect(await call(LIVE_SIM_URL, 'GET', '/health')).toEqual({
      status: 200,
      body: { status: 'ok' },
    });
    expect(await call(VOTE_URL, 'GET', '/health')).toMatchObject({
      status: 200,
      body: { status: 'ok', live_sim: 'connected' },
    });
  });

  test('R-01, R-13: a vote counts while the poll is open; after close the poll is closed and a late vote is 409', async () => {
    // A new live-sim run: vote-service drops old votes and resyncs. The run id
    // comes from live-sim's load response, so the waits below cannot be satisfied
    // by the previous run's applied_seq.
    const loaded = await call<{ snapshot: { run: number } }>(
      LIVE_SIM_URL,
      'POST',
      '/control/load',
      { scenario: 'vote-003-poll-on-ad-break-end' },
    );
    expect(loaded.status).toBe(200);
    const run = loaded.body.snapshot.run;
    await waitForSeq(0, run);

    // t+0: ad_break_end (seq 1) and poll_open (seq 2) in the same tick.
    await call(LIVE_SIM_URL, 'POST', '/control/advance', { ms: 0 });
    await waitForSeq(2, run);

    const key = `smoke-${run}-member-a`;
    const vote = await call(
      VOTE_URL,
      'POST',
      '/polls/poll-1/votes',
      { member_id: 'member-a', option_id: 'option-b' },
      {
        'idempotency-key': key,
      },
    );
    expect(vote).toMatchObject({
      status: 201,
      body: { poll_id: 'poll-1', member_id: 'member-a', option_id: 'option-b', accepted_at_seq: 2 },
    });

    expect((await call(VOTE_URL, 'GET', '/polls/poll-1')).body).toMatchObject({
      state: 'open',
      counts: { 'option-a': 0, 'option-b': 1, 'option-c': 0 },
      total: 1,
      version: 1,
    });

    // t+30000ms: poll_close (seq 3).
    await call(LIVE_SIM_URL, 'POST', '/control/advance', { ms: 30_000 });
    await waitForSeq(3, run);
    expect((await call(VOTE_URL, 'GET', '/polls/poll-1')).body).toMatchObject({
      state: 'closed',
      total: 1,
    });

    const late = await call(
      VOTE_URL,
      'POST',
      '/polls/poll-1/votes',
      { member_id: 'member-b', option_id: 'option-a' },
      {
        'idempotency-key': `smoke-${run}-member-b`,
      },
    );
    expect(late).toEqual({ status: 409, body: { error: 'poll_closed' } });
  });
});
