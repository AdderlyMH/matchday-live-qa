/**
 * CH-105: the polls kill switch is flipped while the member is cut off.
 *
 * Risk:       R-06 (a kill switch not honoured: cached, read only at startup, or
 *             lost across a reconnect).
 * Product rule (ADR 0004, item 10): the poll panel is visible when the poll is
 *             open (or closed and not dismissed), no ad break plays,
 *             polls.enabled is not false and the configuration is known; the
 *             kill switch refuses votes. A flag change is an event, so a client
 *             that was cut off gets it in the replay after its resume.
 * Hypothesis: (a) polls.enabled turned off while the member's live connection is
 *             down: once the connection returns, the replayed flag_change hides
 *             the poll at once (by the second frame after it arrives), focus
 *             goes to a visible element, OK sends no vote; (b) turned off and on
 *             again while cut off, with the poll still open on the server: after
 *             the resume the poll is visible, and a vote is Voted and counted
 *             once. The recorder invariants hold throughout.
 * Fault:      Toxiproxy "down" on the live proxy (every connection closed, new
 *             ones refused) while the flags change; the vote proxy stays up.
 * Expected:   as above.
 * A failure means: tv-web keeps a stale kill switch across a reconnect, or does
 *             not bring the poll back when the switch returns (product, R-06).
 */
import {
  countTestId,
  focusedTestId,
  isVisible,
  nextFrame,
  press,
  recorderLog,
  waitForFocus,
  waitForGone,
  waitForTestId,
  waitForText,
  watchVotes,
} from '@matchday/tv-web-e2e';
import type { Session } from '@matchday/tv-web-e2e';
import { browserStackFromEnv, browserTest } from '../src/browser/harness';
import type { BrowserTestContext } from '../src/browser/harness';
import { appearances } from '../src/browser/page';
import { Experiment } from '../src/harness/experiment';
import { LIVE_PROXY } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

const ex = new Experiment({
  id: 'CH-105',
  risk: 'R-06',
  hypothesis:
    'A kill switch flipped while the member is cut off is applied at once on reconnect (poll hidden, voting blocked); flipped back on while the poll is open, the poll returns and voting works.',
  fault: 'Toxiproxy down on the live proxy while polls.enabled changes',
});
const stack = browserStackFromEnv();

beforeAll(() => ex.assertClean());

/** Opens VOTE-003's poll and returns the session once option-a has focus. */
async function pollOpen(t: BrowserTestContext, member: string): Promise<Session> {
  const s = await t.open({ scenario: 'vote-003-poll-on-ad-break-end', member });
  await s.advanceTo(0);
  await waitForGone(s.page, 'ad-overlay');
  await waitForTestId(s.page, 'poll-panel');
  await waitForFocus(s.page, 'poll-option--option-a');
  return s;
}

/**
 * Cuts the member's live connection, runs `whileCut`, then restores it and
 * waits until the page has received `flagFrames` flag_change frames and painted
 * twice. Returns ms from the restore to that point.
 */
async function partition(
  s: Session,
  whileCut: () => Promise<void>,
  flagFrames: number,
): Promise<number> {
  let restoredAt = 0;
  await withToxics(ex.toxiproxy, async (scope) => {
    await scope.disableProxy(LIVE_PROXY);
    await waitForTestId(s.page, 'connection-banner'); // the member sees the drop
    await whileCut();
    restoredAt = Date.now();
    await scope.enableProxy(LIVE_PROXY);
  });
  await s.waitForFrames('"flag_change"', flagFrames);
  await nextFrame(s.page);
  await nextFrame(s.page);
  return Date.now() - restoredAt;
}

browserTest(
  'CH-105: the kill switch turned off while the member is cut off hides the poll at once on reconnect and blocks voting',
  stack,
  async (t) => {
    const s = await pollOpen(t, 'ch105-a');
    const votes = await watchVotes(s.page, { hold: false });
    const panelWhileCut: number[] = [];
    const restoreMs = await partition(
      s,
      async () => {
        await s.advanceTo(5000);
        await s.setFlag('polls.enabled', false);
        // Cut off, the member cannot know yet: the poll is still on screen.
        panelWhileCut.push(await countTestId(s.page, 'poll-panel'));
      },
      1,
    );
    // At once: the replayed flag_change has been painted.
    expect(await countTestId(s.page, 'poll-panel')).toBe(0);
    expect(await s.page.$$('[data-testid^="poll-option--"]')).toHaveLength(0);
    const focused = await focusedTestId(s.page);
    expect(focused).not.toBeNull();
    expect(await isVisible(s.page, focused!)).toBe(true);
    await waitForGone(s.page, 'connection-banner');

    // OK sends nothing: there is no option, and the switch refuses votes.
    await press(s.page, 'Enter');
    await nextFrame(s.page);
    expect(votes.attempts).toEqual([]);
    expect((await s.stack.votes()).filter((v) => v.member_id === 'ch105-a')).toEqual([]);
    expect(await countTestId(s.page, 'poll-vote-status')).toBe(0);

    ex.note('a_panel_while_cut', panelWhileCut[0]);
    ex.note('a_restore_to_hidden_ms', restoreMs);
    ex.note('a_focus_after', focused);
    ex.note('a_vote_requests', votes.attempts.length);
  },
);

browserTest(
  'CH-105: the kill switch turned off and on again while the member is cut off brings the open poll back and voting works',
  stack,
  async (t) => {
    const s = await pollOpen(t, 'ch105-b');
    const restoreMs = await partition(
      s,
      async () => {
        await s.advanceTo(5000);
        await s.setFlag('polls.enabled', false);
        await s.setFlag('polls.enabled', true);
      },
      2,
    );
    await waitForGone(s.page, 'connection-banner');
    // Product rule: open, no ad, polls.enabled true, config known -> visible.
    expect(await countTestId(s.page, 'poll-panel')).toBe(1);
    expect(await s.page.$$('[data-testid^="poll-option--"]')).toHaveLength(3);
    // Times the poll came back after being hidden (its first appearance at t+0 aside).
    const hiddenAndBack = appearances((await recorderLog(s.page)).states) - 1;

    await waitForFocus(s.page, 'poll-option--option-a');
    await press(s.page, 'Enter');
    await waitForText(s.page, 'poll-vote-status', 'Voted');
    const counted = (await s.stack.votes()).filter((v) => v.member_id === 'ch105-b');
    expect(counted).toHaveLength(1);

    ex.note('b_restore_to_applied_ms', restoreMs);
    // 0: the off and on were painted in one frame; 1: the poll was hidden for a
    // frame and came back (both allowed: the two events are separate messages).
    ex.note('b_poll_reappearances_after_resume', hiddenAndBack);
    ex.note('b_votes_counted', counted.length);
  },
);
