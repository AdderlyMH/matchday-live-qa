/**
 * CH-007: live-sim restarts (a new process, so a new run) while clients are
 * connected.
 *
 * Risk:       R-02 (a member who comes back gets a wrong state).
 * Hypothesis: a client that resumes with its old run after live-sim restarted
 *             gets a snapshot with reset: true, never `resumed`: it can never
 *             resume into another match.
 * Fault:      `docker compose restart live-sim` while a client is connected
 *             through the live proxy. Two cases:
 *             1. the client reconnects as soon as live-sim is back;
 *             2. live-sim is restarted, the show is loaded again (as an operator
 *                would) and plays on, and the client comes back after that.
 *                Before phase 6A's fix live-sim's run id was a counter per
 *                process, so the old and the new show both had run 2.
 * Expected:   in both cases the first message is a reset snapshot of the new
 *             run, and the client's event list then equals the new server log.
 * A failure means: a client resumed into a different play-through (product:
 *             live-sim's run ids repeat across restarts again; found and fixed in
 *             phase 6A, ADR 0014); or live-sim did not come back in time
 *             (environment or infra: read the compose logs).
 */
import { Experiment } from '../src/harness/experiment';
import { toggleFlag } from '../src/harness/scenes';
import { pollUntil } from '../src/harness/wait';
import { LiveProtocolClient } from '../src/protocol/live-protocol-client';
import type { ConnectionRecord } from '../src/protocol/live-protocol-client';
import { compose, toWs } from '../src/stack/stack';

const ex = new Experiment({
  id: 'CH-007',
  risk: 'R-02',
  hypothesis:
    'A client that resumes with its old run after a live-sim restart gets a reset snapshot, never resumed.',
  fault: 'docker compose restart live-sim with a client connected through the live proxy',
});

async function restartLiveSim(): Promise<number> {
  const started = Date.now();
  const result = await compose(['restart', 'live-sim'], 120_000);
  if (result.code !== 0)
    throw new Error(`docker compose restart live-sim failed: ${result.stderr}`);
  await pollUntil(async () => ((await ex.liveSim.health()) ? true : undefined), {
    timeoutMs: 60_000,
    intervalMs: 250,
    what: 'live-sim healthy after the restart',
  });
  return Date.now() - started;
}

function summary(connection: ConnectionRecord | undefined): Record<string, unknown> {
  return { resume: connection?.resume ?? null, first: connection?.first ?? null };
}

beforeAll(() => ex.assertClean());

afterAll(async () => {
  // Leave the stack as the next experiment expects it: vote-service connected again.
  await pollUntil(() => ex.vote.health(), {
    timeoutMs: 60_000,
    intervalMs: 250,
    what: 'vote-service connected to the restarted live-sim',
  });
});

test('CH-007: a client resuming right after a live-sim restart gets a reset snapshot', async () => {
  const oldRun = await ex.liveSim.load('full-match-demo');
  const client = new LiveProtocolClient({ url: toWs(ex.stack.liveProxy), reconnect: 'manual' });
  try {
    client.connect();
    await client.waitFor(() => client.connected, { timeoutMs: 10_000, what: 'the first snapshot' });
    await ex.liveSim.advance(0);
    await toggleFlag(ex.liveSim, 3);
    await client.waitFor(() => client.appliedSeq === 4, { timeoutMs: 10_000, what: 'seq 4' });

    const restartMs = await restartLiveSim();
    await client.waitFor(() => !client.connected, { timeoutMs: 10_000, what: 'the drop' });
    const newRun = (await ex.liveSim.log()).run;

    client.connect();
    await client.waitFor(() => client.connected, { timeoutMs: 10_000, what: 'the reconnect' });
    const reconnect = client.lastConnection;
    ex.note('case1', {
      oldRun,
      newRun,
      restartMs,
      close: client.connections.at(-2)?.closeCode,
      reconnect: summary(reconnect),
    });

    expect(reconnect?.resume).toEqual({ since: 4, run: oldRun });
    expect(reconnect?.first).toBe('reset');
    expect(client.run).toBe(newRun);
    expect(client.events).toEqual([]);
    expect(client.violations).toEqual([]);
  } finally {
    client.stop();
  }
});

test('CH-007: a client resuming after live-sim restarted and the show was loaded again gets a reset snapshot', async () => {
  // A fresh process, then the show: what an operator does after any restart.
  await restartLiveSim();
  const oldRun = await ex.liveSim.load('full-match-demo');
  const client = new LiveProtocolClient({ url: toWs(ex.stack.liveProxy), reconnect: 'manual' });
  try {
    client.connect();
    await client.waitFor(() => client.connected, { timeoutMs: 10_000, what: 'the first snapshot' });
    await ex.liveSim.advance(0);
    await toggleFlag(ex.liveSim, 4); // seq 2..5: flag changes this play-through only
    await client.waitFor(() => client.appliedSeq === 5, { timeoutMs: 10_000, what: 'seq 5' });
    const oldEvents = client.events.map((e) => `${e.seq}:${e.type}`);

    // live-sim restarts; the show is loaded again and plays on before the client is back.
    const restartMs = await restartLiveSim();
    await client.waitFor(() => !client.connected, { timeoutMs: 10_000, what: 'the drop' });
    const newRun = await ex.liveSim.load('full-match-demo');
    await ex.liveSim.advance(0);
    await ex.liveSim.advance(6_300_000);
    const newLog = await ex.liveSim.log();

    client.connect();
    await client.waitFor(() => client.connected, { timeoutMs: 10_000, what: 'the reconnect' });
    await client.waitFor(() => client.appliedSeq >= newLog.events.length, {
      timeoutMs: 10_000,
      what: 'the new log',
    });
    const reconnect = client.lastConnection;
    ex.note('case2', {
      oldRun,
      newRun,
      restartMs,
      reconnect: summary(reconnect),
      client_events: client.events.map((e) => `${e.seq}:${e.type}`),
      old_events: oldEvents,
      server_log: newLog.events.map((e) => `${e.seq}:${e.type}`),
    });

    expect(reconnect?.resume).toEqual({ since: 5, run: oldRun });
    expect(reconnect?.first).toBe('reset');
    expect(client.events).toEqual(newLog.events.slice(client.baseSeq));
  } finally {
    client.stop();
  }
});
