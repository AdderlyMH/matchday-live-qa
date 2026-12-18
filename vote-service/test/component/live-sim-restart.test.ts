/**
 * R-02, R-03 across a live-sim restart (chaos CH-007, docs/adr/0014): vote-service
 * follows live-sim with since+run, so after live-sim restarts and the show is
 * loaded again it must start over from a reset snapshot, never resume into the
 * new play-through with the old one's votes. Two live-sim instances on the same
 * port stand for the process before and after the restart, each with its own
 * run clock (two processes read the wall clock at different times).
 */
import { createLiveSim, DEFAULT_SCENARIOS_DIR } from '@matchday/live-sim';
import type { LiveSim } from '@matchday/live-sim';
import { request, startVoteService, VOTE_003 } from '../helpers/stack';
import type { VoteHandle } from '../helpers/stack';

const CONFIG = {
  control: true,
  clock: 'manual' as const,
  rate: 1,
  scenario: VOTE_003,
  scenariosDir: DEFAULT_SCENARIOS_DIR,
};

async function listen(sim: LiveSim, port = 0): Promise<number> {
  await sim.app.listen({ port, host: '127.0.0.1' });
  const address = sim.app.server.address();
  if (address === null || typeof address === 'string') throw new Error('no TCP address');
  return address.port;
}

async function control<T>(port: number, path: string, body: unknown): Promise<T> {
  const response = await request<T>(`http://127.0.0.1:${port}`, 'POST', path, { body });
  if (response.status !== 200) throw new Error(`${path}: ${response.status}`);
  return response.body;
}

const load = async (port: number): Promise<number> =>
  (await control<{ snapshot: { run: number } }>(port, '/control/load', { scenario: VOTE_003 }))
    .snapshot.run;

describe('R-02: vote-service across a live-sim restart', () => {
  let before: LiveSim | undefined;
  let after: LiveSim | undefined;
  let vote: VoteHandle | undefined;

  afterEach(async () => {
    await vote?.close();
    await before?.app.close();
    await after?.app.close();
    before = after = vote = undefined;
  });

  test('R-02, R-03: after live-sim restarts and the show is loaded again, vote-service starts over from a reset snapshot and keeps no vote of the old play-through', async () => {
    before = await createLiveSim(CONFIG, { runClock: () => 1_797_000_000_000 });
    const port = await listen(before);
    vote = await startVoteService(`http://127.0.0.1:${port}`);

    // The old play-through: the poll opens (seq 2) and a member votes.
    const oldRun = await load(port);
    await vote.resyncAfterNewRun(oldRun);
    await control(port, '/control/advance', { ms: 0 });
    await vote.waitForSeq(2, oldRun);
    expect((await vote.vote('poll-1', 'member-a', 'option-a')).status).toBe(201);

    // live-sim restarts; the new process loads the show again and plays on to
    // the close (seq 3), before vote-service's reconnect comes in.
    await before.app.close();
    await vote.scheduler.whenScheduled(); // the link saw the drop
    after = await createLiveSim(CONFIG, { runClock: () => 1_797_000_005_000 });
    await listen(after, port);
    const newRun = await load(port);
    await control(port, '/control/advance', { ms: 0 });
    await control(port, '/control/advance', { ms: 30_000 });

    vote.scheduler.runNext(); // reconnects with since=2&run=<old run>
    await vote.waitForSeq(3, newRun);

    const applied = await request<{ run: number; applied_seq: number }>(
      vote.url,
      'GET',
      '/control/applied-seq',
    );
    expect(applied.body).toMatchObject({ run: newRun, applied_seq: 3 });
    expect(newRun).not.toBe(oldRun);
    // A reset snapshot drops the old play-through's votes.
    expect(
      (await request<{ votes: unknown[] }>(vote.url, 'GET', '/control/votes')).body.votes,
    ).toEqual([]);
    expect(await vote.poll('poll-1')).toMatchObject({ state: 'closed', total: 0 });
  });
});
