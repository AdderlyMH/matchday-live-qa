import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVoteService } from '../../src/create';
import type { ErrorBody, VoteAccepted } from '../../src/messages';
import type { StoredVote } from '../../src/store/store';
import { request, startLiveSim, startVoteService, VOTE_003 } from '../helpers/stack';
import type { LiveSimHandle, VoteHandle } from '../helpers/stack';

describe('injected failures (fail-next)', () => {
  let live: LiveSimHandle;
  let votes: VoteHandle;

  beforeEach(async () => {
    live = await startLiveSim();
    votes = await startVoteService(live.url);
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);
  });

  afterEach(async () => {
    await votes.close();
    await live.close();
  });

  test('R-03: error_before_commit is 503 and records nothing; the retry with the same key counts once', async () => {
    expect(
      (await votes.post('/control/fail-next', { count: 1, mode: 'error_before_commit' })).status,
    ).toBe(200);
    const failed = await votes.vote<ErrorBody>('poll-1', 'member-a', 'option-b', 'key-1');
    expect(failed).toMatchObject({ status: 503, body: { error: 'injected_failure' } });
    expect((await votes.get<{ votes: StoredVote[] }>('/control/votes')).body.votes).toEqual([]);

    const retry = await votes.vote('poll-1', 'member-a', 'option-b', 'key-1');
    expect(retry.status).toBe(201);
    expect((await votes.poll('poll-1')).total).toBe(1);
  });

  test('R-03: drop_response_after_commit commits, drops the connection; the retry with the same key replays it, counted once', async () => {
    await votes.post('/control/fail-next', { count: 1, mode: 'drop_response_after_commit' });
    await expect(votes.vote('poll-1', 'member-a', 'option-b', 'key-1')).rejects.toThrow();

    const retry = await votes.vote<VoteAccepted>('poll-1', 'member-a', 'option-b', 'key-1');
    expect(retry.status).toBe(200);
    expect(retry.headers.get('idempotent-replay')).toBe('true');
    expect(retry.body).toMatchObject({ vote_id: 'vote-000001', option_id: 'option-b' });
    expect((await votes.poll('poll-1')).total).toBe(1);
    expect((await votes.get<{ votes: StoredVote[] }>('/control/votes')).body.votes).toHaveLength(1);
  });

  test('fail-next counts down, then requests succeed again', async () => {
    await votes.post('/control/fail-next', { count: 2, mode: 'error_before_commit' });
    expect((await votes.vote('poll-1', 'member-a', 'option-a')).status).toBe(503);
    expect((await votes.vote('poll-1', 'member-b', 'option-a')).status).toBe(503);
    expect((await votes.vote('poll-1', 'member-c', 'option-a')).status).toBe(201);
  });

  test.each(['error_before_commit', 'drop_response_after_commit'] as const)(
    'test isolation: fail-next (%s) armed and unused is cleared when vote-service follows a new live-sim run',
    async (mode) => {
      // A test that fails before its vote leaves fail-next armed; the next
      // test loads a new run, and its first vote must not take the failure.
      await votes.post('/control/fail-next', { count: 1, mode });
      const run = await live.load(VOTE_003);
      await votes.resyncAfterNewRun(run);
      await live.post('/control/advance', { ms: 0 });
      await votes.waitForSeq(2, run);

      const fresh = await votes.vote('poll-1', 'member-a', 'option-a', 'key-new-run');
      expect(fresh.status).toBe(201);
      expect(fresh.headers.get('idempotent-replay')).toBeNull();
      expect((await votes.poll('poll-1')).total).toBe(1);
    },
  );

  test('drop_response_after_commit waits for a vote that actually commits', async () => {
    await votes.post('/control/fail-next', { count: 1, mode: 'drop_response_after_commit' });
    expect((await votes.vote('poll-1', 'member-a', 'option-z')).status).toBe(422); // not committed
    await expect(votes.vote('poll-1', 'member-b', 'option-a')).rejects.toThrow();
    expect((await votes.poll('poll-1')).total).toBe(1);
  });
});

describe('restart with the file store, while another poll is current', () => {
  const fixtures = path.join(__dirname, '..', 'fixtures', 'scenarios');
  let live: LiveSimHandle;
  let dir: string;

  beforeEach(async () => {
    live = await startLiveSim('three-polls', fixtures);
    dir = mkdtempSync(path.join(tmpdir(), 'vote-data-'));
  });

  afterEach(async () => {
    await live.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('R-02, R-03: a poll that closed before the restart shows closed with its stored counts, and a new vote gets poll_closed', async () => {
    const first = await startVoteService(live.url, { store: 'file', dataDir: dir });
    await live.post('/control/advance', { ms: 0 }); // poll-1 opens (seq 2)
    await first.waitForSeq(2);
    await first.vote('poll-1', 'member-a', 'option-a', 'key-a');
    await first.vote('poll-1', 'member-b', 'option-a', 'key-b');
    await first.vote('poll-1', 'member-c', 'option-b', 'key-c');
    await first.close();

    // While vote-service is down: poll-1 closes, poll-2 opens and is now live-sim's current poll.
    await live.post('/control/advance', { ms: 25_000 });

    const second = await startVoteService(live.url, { store: 'file', dataDir: dir });
    try {
      expect(await second.poll('poll-1')).toMatchObject({
        state: 'closed',
        counts: { 'option-a': 2, 'option-b': 1 },
        total: 3,
        version: 3,
      });
      expect(await second.vote<ErrorBody>('poll-1', 'member-d', 'option-a', 'key-d')).toMatchObject(
        { status: 409, body: { error: 'poll_closed' } },
      );
      // An old key still replays, even though the poll is closed.
      expect((await second.vote('poll-1', 'member-a', 'option-a', 'key-a')).status).toBe(200);

      // poll-2 (the snapshot's current poll) is open; poll-3 has not opened yet.
      expect((await second.vote('poll-2', 'member-a', 'option-b', 'key-a2')).status).toBe(201);
      expect(
        await second.vote<ErrorBody>('poll-3', 'member-a', 'option-a', 'key-a3'),
      ).toMatchObject({ status: 409, body: { error: 'poll_not_open' } });
    } finally {
      await second.close();
    }
  });
});

describe('restart with the file store', () => {
  let live: LiveSimHandle;
  let dir: string;

  beforeEach(async () => {
    live = await startLiveSim();
    dir = mkdtempSync(path.join(tmpdir(), 'vote-data-'));
    await live.post('/control/advance', { ms: 0 });
  });

  afterEach(async () => {
    await live.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('R-03: a restart mid-poll keeps accepted votes, counts nothing twice and still replays old keys', async () => {
    const first = await startVoteService(live.url, { store: 'file', dataDir: dir });
    const accepted = await first.vote<VoteAccepted>('poll-1', 'member-a', 'option-a', 'key-a');
    await first.vote('poll-1', 'member-b', 'option-b', 'key-b');
    await first.close();
    expect(readFileSync(path.join(dir, 'votes.jsonl'), 'utf8').trimEnd().split('\n')).toHaveLength(
      2,
    );

    const second = await startVoteService(live.url, { store: 'file', dataDir: dir });
    try {
      expect(await second.poll('poll-1')).toMatchObject({ state: 'open', total: 2, version: 2 });

      const replay = await second.vote<VoteAccepted>('poll-1', 'member-a', 'option-a', 'key-a');
      expect(replay).toMatchObject({ status: 200, body: accepted.body });
      expect(replay.headers.get('idempotent-replay')).toBe('true');
      expect(
        await second.vote<ErrorBody>('poll-1', 'member-b', 'option-a', 'key-b2'),
      ).toMatchObject({ status: 409, body: { error: 'already_voted', option_id: 'option-b' } });

      const third = await second.vote<VoteAccepted>('poll-1', 'member-c', 'option-c', 'key-c');
      expect(third.body.vote_id).toBe('vote-000003');
      expect((await second.poll('poll-1')).total).toBe(3);
    } finally {
      await second.close();
    }
  });
});

describe('control API', () => {
  test.each([
    ['POST', '/control/reset'],
    ['GET', '/control/votes'],
    ['GET', '/control/applied-seq'],
    ['POST', '/control/wait-for-seq'],
    ['POST', '/control/fail-next'],
  ] as const)('%s %s is 404 when VOTE_CONTROL is not 1', async (method, url) => {
    const service = await createVoteService({
      port: 0,
      host: '127.0.0.1',
      liveSimUrl: 'http://127.0.0.1:1',
      control: false,
      store: 'memory',
      dataDir: undefined,
    });
    try {
      // Real HTTP, not app.inject (see vote-service/README.md, "Testing notes").
      await service.app.listen({ port: 0, host: '127.0.0.1' });
      const { port } = service.app.server.address() as { port: number };
      const response = await request(`http://127.0.0.1:${port}`, method, url, {
        ...(method === 'POST' ? { body: {} } : {}),
      });
      expect(response.status).toBe(404);
    } finally {
      await service.app.close();
    }
  });

  describe('with the control API on', () => {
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

    test('GET /control/applied-seq', async () => {
      expect((await votes.get('/control/applied-seq')).body).toEqual({
        applied_seq: 0,
        run: 1, // live-sim's run
        live_sim: 'connected',
      });
    });

    test('wait-for-seq returns 504 timeout when the seq is not reached in time', async () => {
      const response = await request(votes.url, 'POST', '/control/wait-for-seq', {
        body: { seq: 99, timeout_ms: 1 },
      });
      expect(response).toMatchObject({
        status: 504,
        body: { error: 'timeout', applied_seq: 0, run: 1 },
      });
    });

    test('reset clears votes and polls, then resyncs from live-sim', async () => {
      await live.post('/control/advance', { ms: 0 });
      await votes.waitForSeq(2);
      await votes.vote('poll-1', 'member-a', 'option-a');
      const run = votes.service.link.run;

      expect((await votes.post('/control/reset')).status).toBe(200);
      // Same live-sim run: the wait still waits, because the link is reconnecting.
      await votes.waitForSeq(2, run);
      expect((await votes.get<{ votes: unknown[] }>('/control/votes')).body.votes).toEqual([]);
      expect(await votes.poll('poll-1')).toMatchObject({ state: 'open', total: 0 });
    });

    test.each([
      ['/control/wait-for-seq', { seq: 1, timeout_ms: 10_001 }, 'timeout_ms'],
      ['/control/wait-for-seq', { seq: -1 }, 'seq'],
      ['/control/fail-next', { count: 1, mode: 'explode' }, 'mode'],
      ['/control/fail-next', { count: 0, mode: 'error_before_commit' }, 'count'],
      ['/control/reset', { hard: true }, '(root)'],
    ])('POST %s with %j is 400 with details for %s', async (route, body, field) => {
      const response = await votes.post<ErrorBody>(route, body);
      expect(response.status).toBe(400);
      expect(response.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: field })]),
      );
    });
  });
});
