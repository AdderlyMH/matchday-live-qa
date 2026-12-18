/**
 * CH-102: a member joins mid-match over a slow network that cuts every
 * message into small pieces.
 *
 * Risks:      R-02 (a member who joins mid-event gets a wrong state), R-04
 *             (events replayed or applied twice).
 * Hypothesis: through 800 ms of added latency and TCP data cut into 4-28 byte
 *             pieces, the real tv-web still reaches exactly SYNC-001's screen:
 *             score 1-0, Half time, 45:00, the ad break on, no feed item and no
 *             announcement for the events before the join, then the poll and
 *             the second goal once each; no event before the join reaches the
 *             page as an event message; the recorder invariants I1-I4 hold.
 * Fault:      on the live proxy's downstream stream, from before the page opens
 *             to the end: latency 800 ms and slicer (16 +/- 12 bytes, 50 us).
 * Expected:   SYNC-001's expected results, every WebSocket event message the
 *             page receives has seq > 4 (the snapshot covers 1-4), and the goal
 *             is announced once.
 * A failure means: tv-web rebuilds a mid-match state wrongly or replays events
 *             when messages arrive slowly and in pieces (product, R-02/R-04); a
 *             wait running out under the latency would be a test bound to look
 *             at first (the latency is far below WAIT_MS).
 */
import {
  countTestId,
  feedIds,
  recorderLog,
  textOf,
  waitForGone,
  waitForTestId,
  waitForText,
} from '@matchday/tv-web-e2e';
import { browserStackFromEnv, browserTest } from '../src/browser/harness';
import { Experiment } from '../src/harness/experiment';
import { LIVE_PROXY } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

const LATENCY_MS = 800;

const ex = new Experiment({
  id: 'CH-102',
  risk: 'R-02, R-04',
  hypothesis:
    "A member joining mid-match through 800 ms latency and sliced TCP data reaches SYNC-001's screen, with nothing replayed and the invariants holding.",
  fault: `latency ${LATENCY_MS} ms + slicer 16+/-12 bytes on the live proxy, downstream, from before the join`,
});
const stack = browserStackFromEnv();

beforeAll(() => ex.assertClean());

/** seq of every event message in the page's WebSocket frames. */
function eventSeqs(frames: readonly string[]): number[] {
  return frames.flatMap((frame) => {
    try {
      const message = JSON.parse(frame) as { type?: string; event?: { seq?: number } };
      return message.type === 'event' && typeof message.event?.seq === 'number'
        ? [message.event.seq]
        : [];
    } catch {
      return [];
    }
  });
}

browserTest(
  'CH-102: a member joining mid-match over a slow, sliced network sees the right state with nothing replayed',
  stack,
  async (t) => {
    await withToxics(ex.toxiproxy, async (scope) => {
      await scope.add(LIVE_PROXY, {
        name: 'ch102-latency',
        type: 'latency',
        stream: 'downstream',
        attributes: { latency: LATENCY_MS, jitter: 0 },
      });
      await scope.add(LIVE_PROXY, {
        name: 'ch102-slicer',
        type: 'slicer',
        stream: 'downstream',
        attributes: { average_size: 16, size_variation: 12, delay: 50 },
      });

      // Live-sim at t+2730000 ms before the app opens (SYNC-001's precondition).
      const joinStarted = Date.now();
      const s = await t.open({ scenario: 'full-match-demo', startAt: 2_730_000 });
      const joinMs = Date.now() - joinStarted;
      const { page } = s;
      expect(await countTestId(page, 'connection-banner')).toBe(0);
      expect(await textOf(page, 'score-home')).toBe('1');
      expect(await textOf(page, 'score-away')).toBe('0');
      expect(await textOf(page, 'match-period')).toBe('Half time');
      expect(await textOf(page, 'match-clock')).toBe('45:00');
      expect(await countTestId(page, 'ad-overlay')).toBe(1);
      expect(await feedIds(page)).toEqual([]);
      expect((await recorderLog(page)).announcements).toEqual([]);

      // t+2760000 ms: ad_break_end and poll_open, through the slow network.
      const pollStarted = Date.now();
      await s.advanceTo(2_760_000);
      await waitForGone(page, 'ad-overlay');
      await waitForTestId(page, 'poll-panel');
      const pollMs = Date.now() - pollStarted;
      expect(await textOf(page, 'poll-question')).toBe('Who had the better first half?');
      await waitForTestId(page, 'feed-item--evt-0006');

      // t+4980000 ms: the away goal.
      await s.advanceTo(4_980_000);
      await waitForText(page, 'score-away', '1');
      await waitForText(page, 'match-period', 'Second half');
      const ids = await feedIds(page);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.every((id) => id >= 'evt-0005')).toBe(true);
      const goals = (await recorderLog(page)).announcements.filter((a) =>
        a.text.startsWith('Goal'),
      );
      expect(goals).toHaveLength(1);

      const seqs = eventSeqs(s.framesReceived);
      expect(seqs.filter((seq) => seq <= 4)).toEqual([]);
      expect(new Set(seqs).size).toBe(seqs.length);

      ex.note('join_to_first_snapshot_ms', joinMs);
      ex.note('advance_to_poll_visible_ms', pollMs);
      ex.note('event_frames', seqs.length);
      ex.note('feed_items', ids.length);
    });
  },
);
