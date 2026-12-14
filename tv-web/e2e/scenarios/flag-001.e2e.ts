/**
 * test-plan/scenarios/FLAG-001.yaml: the polls kill switch hides an open poll
 * at once and blocks voting.
 */
import {
  countTestId,
  focusedTestId,
  isVisible,
  nextFrame,
  press,
  waitForFocus,
  waitForGone,
  waitForTestId,
} from '../harness/dom';
import { e2eTest } from '../harness/session';
import { watchVotes } from '../harness/votes';

e2eTest(
  'FLAG-001: The polls kill switch hides an open poll at once and blocks voting',
  async (t) => {
    const s = await t.startSession({ scenario: 'vote-003-poll-on-ad-break-end' });
    const { page, stack } = s;
    const votes = await watchVotes(page, { hold: false });

    // t+0ms ad_break_end, poll_open
    await s.advanceTo(0);
    await waitForGone(page, 'ad-overlay');
    await waitForTestId(page, 'poll-panel');
    await waitForFocus(page, 'poll-option--option-a');

    // t+5000ms flag_change polls.enabled=false (PUT /control/flags/polls.enabled).
    // "At once": once the client has received the flag_change frame and painted,
    // the panel must already be gone - checked without waiting.
    await s.advanceTo(5000);
    await s.setFlag('polls.enabled', false);
    await s.waitForFrames('"flag_change"');
    await nextFrame(page);
    await nextFrame(page);
    expect(await countTestId(page, 'poll-panel')).toBe(0);
    expect(await page.$$('[data-testid^="poll-option--"]')).toHaveLength(0);
    expect(await focusedTestId(page)).toBe('feed-list');
    expect(await isVisible(page, 'feed-list')).toBe(true);

    // t+6000ms OK: there is no option to vote for; nothing is sent.
    await s.advanceTo(6000);
    await press(page, 'Enter');
    await nextFrame(page);
    expect(votes.attempts).toEqual([]);
    expect(await stack.votes()).toEqual([]);
    expect(await countTestId(page, 'poll-vote-status')).toBe(0);

    // t+30000ms poll_close: still hidden, no results (the kill switch is still off).
    await s.advanceTo(30_000);
    await s.waitForFrames('"poll_close"');
    await nextFrame(page);
    await nextFrame(page);
    expect(await countTestId(page, 'poll-panel')).toBe(0);
    expect(await countTestId(page, 'poll-results-label')).toBe(0);
  },
);
