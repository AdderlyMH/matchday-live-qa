import type { StoredVote } from '../../src/store/store';
import { FULL_MATCH, request, startLiveSim, startVoteService, VOTE_003 } from '../helpers/stack';
import type { LiveSimHandle, VoteHandle } from '../helpers/stack';

describe('following live-sim', () => {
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

  test('R-03, R-04: after a live-sim disconnect it resumes with since: no gap, no double count', async () => {
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);
    for (const member of ['member-a', 'member-b']) {
      expect((await votes.vote('poll-1', member, 'option-a')).status).toBe(201);
    }

    await live.post('/control/inject/disconnect');
    await votes.scheduler.whenScheduled();
    expect(votes.scheduler.delays).toEqual([250]);
    expect((await votes.get('/health')).body).toMatchObject({ live_sim: 'connecting' });

    // While vote-service is away: the poll closes and a flag changes (seq 3, 4).
    await live.post('/control/advance', { ms: 30_000 });
    await request(live.url, 'PUT', '/control/flags/polls.enabled', { body: { enabled: false } });

    votes.scheduler.runNext();
    await votes.waitForSeq(4);
    const poll = await votes.poll('poll-1');
    expect(poll).toMatchObject({ state: 'closed', total: 2, applied_seq: 4 });
    expect(votes.service.link.run).toBe(1); // resumed in live-sim run 1, not a new run
    expect((await votes.vote('poll-1', 'member-c', 'option-a')).status).toBe(409);
  });

  test('R-03: it resumes again and again while events keep arriving, applying each seq exactly once', async () => {
    await votes.resyncAfterNewRun(await live.load(FULL_MATCH));
    const applied: number[] = [];
    votes.service.engine.onApplied((seq) => applied.push(seq));

    for (let round = 0; round < 6; round++) {
      await live.post('/control/advance', { ms: 600_000 }); // applied live
      await live.post('/control/inject/disconnect');
      await votes.scheduler.whenScheduled();
      await live.post('/control/advance', { ms: 600_000 }); // missed while away
      votes.scheduler.runNext();
      // Events keep arriving while the resume happens.
      await Promise.all([votes.waitForSeq(0), live.post('/control/advance', { ms: 300_000 })]);
    }
    await votes.waitForSeq(11);
    expect(applied).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
  });

  test('R-02: a new live-sim run (load) drops all polls and votes and starts again', async () => {
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);
    await votes.vote('poll-1', 'member-a', 'option-a');

    const run = await live.load(VOTE_003);
    expect(run).toBe(2);
    await votes.resyncAfterNewRun(run);

    expect((await votes.get<{ votes: StoredVote[] }>('/control/votes')).body.votes).toEqual([]);
    expect(await votes.poll('poll-1')).toMatchObject({
      state: 'not_open',
      total: 0,
      applied_seq: 0,
    });
    expect(votes.service.link.run).toBe(2); // live-sim's run

    // The new run plays normally, and member-a may vote again.
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2, run);
    expect((await votes.vote('poll-1', 'member-a', 'option-b')).status).toBe(201);
  });

  test('R-02: started mid-poll, it syncs the open poll from the live-sim snapshot', async () => {
    await live.post('/control/advance', { ms: 10_000 });
    const late = await startVoteService(live.url);
    try {
      expect(await late.poll('poll-1')).toMatchObject({ state: 'open', applied_seq: 2 });
      expect((await late.vote('poll-1', 'member-a', 'option-c')).status).toBe(201);
    } finally {
      await late.close();
    }
  });

  test('R-02: started after the poll closed, it syncs the closed poll from the snapshot', async () => {
    await live.post('/control/advance', { ms: 40_000 });
    const late = await startVoteService(live.url);
    try {
      expect(await late.poll('poll-1')).toMatchObject({ state: 'closed', applied_seq: 3 });
    } finally {
      await late.close();
    }
  });

  test('R-04: duplicate poll_open re-delivered by live-sim changes nothing', async () => {
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);
    await votes.vote('poll-1', 'member-a', 'option-a');
    await live.post('/control/inject/duplicate', { event_id: 'evt-0002' });
    await live.post('/control/advance', { ms: 30_000 });
    await votes.waitForSeq(3);
    expect(await votes.poll('poll-1')).toMatchObject({ state: 'closed', total: 1 });
  });
});
