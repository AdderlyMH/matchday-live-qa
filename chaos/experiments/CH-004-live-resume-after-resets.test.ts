/**
 * CH-004: a client's live-sim connection is reset again and again while the
 * show goes on.
 *
 * Risks:      R-02 (a member who comes back gets a wrong state), R-04
 *             (duplicates or out-of-order events).
 * Hypothesis: after each reset the client resumes with since+run, gets
 *             `resumed` (never a reset snapshot: the run did not change), and
 *             its event list equals live-sim's log: no gap, no duplicate, seq
 *             strictly increasing; nothing at or below `since` is sent again.
 * Fault:      reset_peer (timeout 0) on the live proxy's downstream stream,
 *             ROUNDS times. The next byte live-sim sends resets the connection
 *             (TCP RST, close 1006), and so does every reconnect attempt while
 *             the toxic is on. Meanwhile the virtual clock advances and flag
 *             changes are emitted, so the client misses events. Then the toxic
 *             is removed and the client's own backoff brings it back.
 * Expected:   ROUNDS resumes; client events = server log (deep equal, every
 *             field); 0 duplicates; 0 violations; at least one failed
 *             reconnect attempt per round (the fault really cut the network).
 * A failure means: a resume with a gap, a replay of old events, or a reset
 *             snapshot within one run (product: live-sim's resume protocol under
 *             real resets); or no cut at all (environment: Toxiproxy behaviour).
 */
import { Experiment } from '../src/harness/experiment';
import { strictlyIncreasingFrom, toggleFlag } from '../src/harness/scenes';
import { LiveProtocolClient } from '../src/protocol/live-protocol-client';
import { LIVE_PROXY, toWs } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

const ROUNDS = 5;
/** full-match-demo plays 6,300,000 virtual ms; each round moves part of it. */
const STEP_MS = 1_300_000;

const ex = new Experiment({
  id: 'CH-004',
  risk: 'R-02, R-04',
  hypothesis:
    'After each connection reset the client resumes (since+run) with no gap, no duplicate and nothing replayed; its event list equals the server log.',
  fault: `reset_peer downstream on the live proxy, ${ROUNDS} times, while the clock advances`,
});

beforeAll(() => ex.assertClean());

test('CH-004: a client reset again and again while events are emitted resumes with no gap and no duplicate', async () => {
  const run = await ex.liveSim.load('full-match-demo');
  const client = new LiveProtocolClient({
    url: toWs(ex.stack.liveProxy),
    reconnect: { initialMs: 50, maxMs: 400 },
  });
  const serverLastSeq = async (): Promise<number> => (await ex.liveSim.log()).events.length;
  const caughtUp = async (what: string): Promise<void> => {
    const last = await serverLastSeq();
    await client.waitFor(() => client.connected && client.appliedSeq === last, {
      timeoutMs: 15_000,
      what,
    });
  };

  const rounds: {
    cutAtSeq: number;
    missed: number;
    failedAttempts: number;
    resumedFrom: number;
  }[] = [];
  try {
    client.connect();
    await client.waitFor(() => client.connected, { timeoutMs: 10_000, what: 'the first snapshot' });
    expect(client.run).toBe(run);
    await ex.liveSim.advance(0); // kick-off
    await toggleFlag(ex.liveSim, 2);
    await caughtUp('the first events');

    for (let round = 1; round <= ROUNDS; round += 1) {
      const connectionsBefore = client.connections.length;
      const cutAtSeq = client.appliedSeq;
      await withToxics(ex.toxiproxy, async (scope) => {
        await scope.add(LIVE_PROXY, {
          name: `ch004-reset-${round}`,
          type: 'reset_peer',
          stream: 'downstream',
          attributes: { timeout: 0 },
        });
        // The next event is the first byte after the toxic: it resets the connection.
        await toggleFlag(ex.liveSim, 1);
        await client.waitFor(() => !client.connected, {
          timeoutMs: 10_000,
          what: `the reset in round ${round}`,
        });
        // The show goes on while the client is cut off, and its reconnects are reset too.
        await ex.liveSim.advance(STEP_MS);
        await toggleFlag(ex.liveSim, 3);
        await client.waitFor(() => client.connections.length >= connectionsBefore + 2, {
          timeoutMs: 10_000,
          what: `a reconnect attempt to fail in round ${round}`,
        });
      });
      await caughtUp(`the resume in round ${round}`);
      const resumed = client.lastConnection;
      rounds.push({
        cutAtSeq,
        missed: client.appliedSeq - cutAtSeq,
        failedAttempts: client.connections.length - connectionsBefore - 1,
        resumedFrom: resumed?.resume?.since ?? -1,
      });
      expect(resumed?.first).toBe('resumed');
      // Nothing it already had was sent again.
      expect(resumed?.resume?.since).toBe(cutAtSeq);
    }
  } finally {
    client.stop();
  }

  const log = await ex.liveSim.log();
  ex.note('rounds', rounds);
  ex.note('events', log.events.length);
  ex.note('connections', client.connections.length);
  ex.note('resumes', client.resumes);
  ex.note('resets', client.resets);
  ex.note('duplicates', client.duplicates);
  ex.note('messages', client.records.length);
  ex.note('violations', client.violations);

  expect(log.run).toBe(run);
  expect(client.violations).toEqual([]);
  expect(client.duplicates).toBe(0);
  expect(client.resets).toBe(0);
  expect(client.resumes).toBe(ROUNDS);
  expect(client.baseSeq).toBe(0);
  expect(client.events).toEqual(log.events);
  expect(strictlyIncreasingFrom(client.events, 1)).toBe(true);
  for (const r of rounds) {
    expect(r.failedAttempts).toBeGreaterThanOrEqual(1);
    expect(r.missed).toBeGreaterThan(0);
  }
});
