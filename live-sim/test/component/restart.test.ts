/**
 * R-02 across a live-sim restart (chaos CH-007, docs/adr/0014-chaos-toxiproxy.md):
 * a client from a play-through of the old process must never resume into a
 * play-through of the new one, even after the same load sequence. Two
 * createLiveSim instances on the same port stand for the process before and
 * after the restart; each gets its own run clock, as two processes would read
 * the wall clock at different times.
 */
import { DEFAULT_SCENARIOS_DIR } from '../../src/config';
import { createLiveSim } from '../../src/server/create';
import type { LiveSim } from '../../src/server/create';
import { LiveClient } from '../helpers/live-client';
import { FULL_MATCH } from '../helpers/server';

const CONFIG = {
  control: true,
  clock: 'manual' as const,
  rate: 1,
  scenario: FULL_MATCH,
  scenariosDir: DEFAULT_SCENARIOS_DIR,
};

async function listen(sim: LiveSim, port = 0): Promise<number> {
  await sim.app.listen({ port, host: '127.0.0.1' });
  const address = sim.app.server.address();
  if (address === null || typeof address === 'string') throw new Error('no TCP address');
  return address.port;
}

async function post<T>(port: number, path: string, body: unknown): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

const load = async (port: number): Promise<number> =>
  (await post<{ snapshot: { run: number } }>(port, '/control/load', { scenario: FULL_MATCH }))
    .snapshot.run;

describe('R-02: run ids across a live-sim restart', () => {
  let before: LiveSim | undefined;
  let after: LiveSim | undefined;
  const clients: LiveClient[] = [];

  afterEach(async () => {
    await Promise.all(clients.map((c) => c.close()));
    clients.length = 0;
    await before?.app.close();
    await after?.app.close();
    before = after = undefined;
  });

  test('R-02: a client resuming with the old process run gets a reset snapshot after the same load sequence, never resumed', async () => {
    // The process before the restart: start, load the show, play to seq 3.
    before = await createLiveSim(CONFIG, { runClock: () => 1_797_000_000_000 });
    const port = await listen(before);
    const oldRun = await load(port);
    const client = await LiveClient.connect(`ws://127.0.0.1:${port}/live`);
    clients.push(client);
    await post(port, '/control/advance', { ms: 2_700_000 }); // match_start, goal, half_time
    await client.waitForEvents(3);
    await before.app.close(); // the process stops; the client's socket is gone
    await client.closed;

    // The process after the restart, 5 s later on the wall clock: the same load
    // sequence, and the show plays on past the client's seq.
    after = await createLiveSim(CONFIG, { runClock: () => 1_797_000_005_000 });
    await listen(after, port);
    const newRun = await load(port);
    await post(port, '/control/advance', { ms: 6_300_000 });

    const back = await LiveClient.connect(`ws://127.0.0.1:${port}/live?since=3&run=${oldRun}`);
    clients.push(back);
    const [first] = await back.waitForMessages(1);

    expect(newRun).not.toBe(oldRun);
    expect(newRun).toBeGreaterThan(oldRun);
    expect(first).toMatchObject({ type: 'snapshot', reset: true, snapshot: { run: newRun } });
  });

  test('R-02: by default the first run of a process comes from the wall clock, so a restarted process starts above every run of the one before', async () => {
    const startedAt = Date.now();
    before = await createLiveSim(CONFIG);
    expect(before.engine.run).toBeGreaterThanOrEqual(startedAt);
    expect(before.engine.run).toBeLessThanOrEqual(Date.now());
    expect(Number.isSafeInteger(before.engine.run)).toBe(true);
  });
});
