/**
 * CH-005: live-sim's messages are split into small pieces, and the connection
 * is cut in the middle of a message.
 *
 * Risk:       R-04 (corrupted or duplicated messages applied).
 * Hypothesis: a client never accepts a corrupted or half-received event: with
 *             every message split into 4-28 byte pieces it gets each message
 *             whole; when the connection is cut part-way through a message,
 *             it has exactly the messages that arrived whole before the cut,
 *             nothing of the cut one, and after resuming its event list equals
 *             live-sim's log.
 * Fault:      slicer (average 16 bytes, variation 12, 50 µs apart) on the live
 *             proxy's downstream stream for the whole experiment; then, CUTS
 *             times, limit_data on the same stream, which passes N more bytes
 *             and closes the connection, cutting the frame that crosses N.
 *             The experiment removes limit_data before the client reconnects.
 * Expected:   0 invalid messages, 0 violations, 0 duplicates; for each cut,
 *             the whole frames before byte N arrived and nothing after (counted
 *             from the frame sizes: 2-byte header + payload under 126 bytes, 4
 *             bytes up to 64 KiB; live-sim does not compress); every cut falls
 *             inside a frame; resumes = CUTS; client events = server log.
 * A failure means: a partial or merged message reached the client as an event
 *             (product, in live-sim's framing, or in the ws library); events
 *             lost or doubled across the cut (product: resume protocol); a cut
 *             that did not land inside a frame (test: pick other offsets).
 */
import { Experiment } from '../src/harness/experiment';
import { strictlyIncreasingFrom, toggleFlag } from '../src/harness/scenes';
import { LiveProtocolClient } from '../src/protocol/live-protocol-client';
import { LIVE_PROXY, toWs } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

/** Bytes limit_data lets through after it is added, one cut each. */
const CUTS = [37, 150, 263, 401, 555] as const;
/** Events emitted after each limit_data: more bytes than the largest cut. */
const EVENTS_PER_CUT = 8;

/** A server-to-client WebSocket frame: unmasked header + payload. */
function frameBytes(payload: number): number {
  return payload < 126 ? 2 + payload : payload < 65_536 ? 4 + payload : 10 + payload;
}

const ex = new Experiment({
  id: 'CH-005',
  risk: 'R-04',
  hypothesis:
    'Under tiny TCP slices and connections cut mid-message, no corrupted or half-received event is accepted and the client recovers to the server log.',
  fault: `slicer 16±12 bytes downstream throughout; limit_data at ${CUTS.join(', ')} bytes`,
});

beforeAll(() => ex.assertClean());

test('CH-005: sliced messages arrive whole, and a connection cut mid-message loses nothing after the resume', async () => {
  const run = await ex.liveSim.load('full-match-demo');
  const client = new LiveProtocolClient({ url: toWs(ex.stack.liveProxy), reconnect: 'manual' });
  const caughtUp = async (what: string): Promise<void> => {
    const last = (await ex.liveSim.log()).events.length;
    await client.waitFor(() => client.connected && client.appliedSeq === last, {
      timeoutMs: 20_000,
      what,
    });
  };

  const cuts: {
    bytes: number;
    wholeFramesBefore: number;
    received: number;
    insideFrame: boolean;
    frameSizes: number[];
  }[] = [];
  try {
    await withToxics(ex.toxiproxy, async (scope) => {
      await scope.add(LIVE_PROXY, {
        name: 'ch005-slicer',
        type: 'slicer',
        stream: 'downstream',
        attributes: { average_size: 16, size_variation: 12, delay: 50 },
      });

      // Part 1: the whole match and some flag changes, sliced.
      client.connect();
      await client.waitFor(() => client.connected, {
        timeoutMs: 10_000,
        what: 'the first snapshot (sliced)',
      });
      expect(client.run).toBe(run);
      await ex.liveSim.advance(0);
      await ex.liveSim.advance(6_300_000);
      await toggleFlag(ex.liveSim, 20);
      await caughtUp('the sliced match');

      // Part 2: cuts inside a message.
      for (const [index, bytes] of CUTS.entries()) {
        const seqBefore = client.appliedSeq;
        const cutConnection = client.lastConnection?.index ?? -1;
        const name = `ch005-limit-${index + 1}`;
        await scope.add(LIVE_PROXY, {
          name,
          type: 'limit_data',
          stream: 'downstream',
          attributes: { bytes },
        });
        await toggleFlag(ex.liveSim, EVENTS_PER_CUT);
        await client.waitFor(() => !client.connected, {
          timeoutMs: 10_000,
          what: `the cut at ${bytes} bytes`,
        });
        await scope.remove(LIVE_PROXY, name);
        client.connect();
        await caughtUp(`the resume after the cut at ${bytes} bytes`);

        // The sizes of the messages sent after the toxic, from where they finally arrived whole.
        const frameSizes = Array.from({ length: EVENTS_PER_CUT }, (_, i) => {
          const record = client.records.find(
            (r) => r.seq === seqBefore + 1 + i && r.outcome === 'applied',
          );
          return frameBytes(record?.bytes ?? Number.NaN);
        });
        let wholeFramesBefore = 0;
        let sum = 0;
        for (const size of frameSizes) {
          if (sum + size > bytes) break;
          sum += size;
          wholeFramesBefore += 1;
        }
        const received = client.records.filter(
          (r) => r.connection === cutConnection && r.seq !== null && r.seq > seqBefore,
        ).length;
        cuts.push({ bytes, wholeFramesBefore, received, insideFrame: sum < bytes, frameSizes });
      }
    });
  } finally {
    client.stop();
  }

  const log = await ex.liveSim.log();
  ex.note('cuts', cuts);
  ex.note('events', log.events.length);
  ex.note('messages', client.records.length);
  ex.note('connections', client.connections.length);
  ex.note('resumes', client.resumes);
  ex.note('duplicates', client.duplicates);
  ex.note('invalid', client.records.filter((r) => r.outcome === 'invalid').length);
  ex.note('violations', client.violations);

  expect(client.violations).toEqual([]);
  expect(client.records.filter((r) => r.outcome === 'invalid')).toEqual([]);
  expect(client.duplicates).toBe(0);
  expect(client.resumes).toBe(CUTS.length);
  expect(client.resets).toBe(0);
  for (const cut of cuts) {
    expect(cut.insideFrame).toBe(true);
    expect(cut.received).toBe(cut.wholeFramesBefore);
  }
  expect(client.events).toEqual(log.events);
  expect(strictlyIncreasingFrom(client.events, 1)).toBe(true);
});
