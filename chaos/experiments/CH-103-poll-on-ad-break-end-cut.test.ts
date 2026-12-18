/**
 * CH-103: the connection is cut between the two same-tick events of VOTE-003.
 *
 * Risk:       R-01 (a poll that opens as the ad break ends is shown in the wrong
 *             order: hidden behind the ad, shown during it, or twice).
 * Hypothesis: when live-sim's connection is cut right after the first of the
 *             two t+0 messages (ad_break_end then poll_open, or the reverse with
 *             arrival reversed_within_tick) and tv-web resumes, the poll appears
 *             exactly once, never while the ad overlay is shown (recorder I1),
 *             focus moves to the first option once (FOCUS-001), and a vote
 *             afterwards is Voted and counted once.
 * Fault:      limit_data on the live proxy's downstream stream sized to exactly
 *             the first message's WebSocket frame (2-byte header + payload:
 *             94 bytes for ad_break_end, 109 for poll_open), so the connection
 *             closes after one whole message; reconnect attempts are cut too
 *             until the toxic is removed, after the first one is seen.
 * Expected:   as above; the resume carries since and run; with the reversed
 *             order, poll_open arrives before ad_break_end and must wait for it
 *             (applied by seq, not by arrival).
 * A failure means: tv-web applies events by arrival or shows the poll during
 *             the ad break when a connection drops between same-tick events
 *             (product, R-01); a frame size that no longer matches (test: the
 *             experiment checks the emitted messages against the sizes it used).
 */
import {
  countTestId,
  press,
  recorderLog,
  waitForFocus,
  waitForTestId,
  waitForText,
} from '@matchday/tv-web-e2e';
import type { Arrival } from '@matchday/tv-web-e2e';
import { browserStackFromEnv, browserTest } from '../src/browser/harness';
import { appearances, focusMovesTo, watchLiveSockets } from '../src/browser/page';
import { Experiment } from '../src/harness/experiment';
import { LIVE_PROXY } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

/** live-sim's two t+0 messages of vote-003 and their WebSocket frame sizes. */
const MESSAGES = {
  ad_break_end: { seq: 1, frame: 94 },
  poll_open: { seq: 2, frame: 109 },
} as const;

const VARIANTS: [string, Arrival, keyof typeof MESSAGES][] = [
  ['a', 'as_emitted', 'ad_break_end'],
  ['b', 'reversed_within_tick', 'poll_open'],
];

const ex = new Experiment({
  id: 'CH-103',
  risk: 'R-01',
  hypothesis:
    'With the live connection cut between the two same-tick messages of VOTE-003 (both arrival orders) and resumed, the poll appears exactly once, never during the ad break, focus moves once.',
  fault: 'limit_data on the live proxy sized to the first message frame (94 or 109 bytes)',
});
const stack = browserStackFromEnv();

beforeAll(() => ex.assertClean());

for (const [variant, arrival, first] of VARIANTS) {
  browserTest(
    `CH-103: a cut between ad_break_end and poll_open, then a resume, shows the poll once and never during the ad [${variant}]`,
    stack,
    async (t) => {
      const s = await t.open({
        scenario: 'vote-003-poll-on-ad-break-end',
        arrival,
        member: `ch103-${variant}`,
      });
      const { page } = s;
      await waitForTestId(page, 'ad-overlay');
      const sockets = await watchLiveSockets(page);

      await withToxics(ex.toxiproxy, async (scope) => {
        await scope.add(LIVE_PROXY, {
          name: `ch103-cut-${variant}`,
          type: 'limit_data',
          stream: 'downstream',
          attributes: { bytes: MESSAGES[first].frame },
        });
        const emitted = await s.advanceTo(0);
        // The sizes this experiment cuts at are the real messages' sizes.
        for (const event of emitted) {
          const size = JSON.stringify({ type: 'event', event }).length + 2;
          expect({ type: event.type, size }).toEqual({
            type: event.type,
            size: MESSAGES[event.type as keyof typeof MESSAGES].frame,
          });
        }
        // The cut connection is gone once tv-web tries again.
        await sockets.waitForOpened(1);
      });

      await waitForTestId(page, 'poll-panel');
      await waitForFocus(page, 'poll-option--option-a');
      expect(await countTestId(page, 'ad-overlay')).toBe(0);
      expect(await countTestId(page, 'poll-panel')).toBe(1);

      const log = await recorderLog(page);
      const pollAppearances = appearances(log.states);
      const focusMoves = focusMovesTo(log.states, 'poll-option--option-a');
      expect(pollAppearances).toBe(1);
      expect(focusMoves).toBe(1);
      const resumes = s.webSocketUrls.filter((url) => url.includes('since='));
      expect(resumes.length).toBeGreaterThanOrEqual(1);
      expect(resumes.at(-1)).toContain(`run=${s.run}`);
      // The cut came after exactly one whole message: ad_break_end was applied (since=1);
      // poll_open alone was held for seq 1, never applied (since=0).
      expect(resumes[0]).toContain(first === 'ad_break_end' ? 'since=1&' : 'since=0&');

      // A vote now is counted once.
      await press(page, 'Enter');
      await waitForText(page, 'poll-vote-status', 'Voted');
      const counted = (await s.stack.votes()).filter((v) => v.member_id === `ch103-${variant}`);
      expect(counted).toHaveLength(1);

      const eventFrames = s.framesReceived.filter((f) => f.includes('"type":"event"'));
      ex.note(`variant_${variant}`, {
        arrival,
        first_message: first,
        cut_after_bytes: MESSAGES[first].frame,
        reconnect_attempts: sockets.opened.length,
        resume_urls: resumes.map((u) => u.slice(u.indexOf('?'))),
        event_frames: eventFrames.length,
        poll_appearances: pollAppearances,
        focus_moves_to_first_option: focusMoves,
      });
    },
  );
}
