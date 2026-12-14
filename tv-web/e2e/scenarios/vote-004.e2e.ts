/**
 * test-plan/scenarios/VOTE-004.yaml: a vote that reaches vote-service after
 * poll_close is not counted, and the member is told.
 */
import {
  nextFrame,
  press,
  recorderLog,
  textOf,
  waitForFocus,
  waitForGone,
  waitForTestId,
  waitForText,
} from '../harness/dom';
import { e2eTest } from '../harness/session';
import { holdVoteRequests } from '../harness/votes';

e2eTest(
  'VOTE-004: A vote that reaches vote-service after poll_close is not counted, and the member is told',
  async (t) => {
    const s = await t.startSession({ scenario: 'vote-003-poll-on-ad-break-end' });
    const { page, stack } = s;
    expect(await stack.votes()).toEqual([]);

    // t+0ms ad_break_end, poll_open
    await s.advanceTo(0);
    await waitForGone(page, 'ad-overlay');
    await waitForTestId(page, 'poll-panel');

    // t+2000ms hold_vote_requests: nothing changes on screen.
    await s.advanceTo(2000);
    const held = await holdVoteRequests(page);
    await nextFrame(page);
    expect(await textOf(page, 'poll-vote-status')).toBe('');

    // t+2100ms vote option-b: "Vote sent"; the request is held, so vote-service has nothing.
    await s.advanceTo(2100);
    await waitForFocus(page, 'poll-option--option-a');
    await press(page, 'ArrowDown');
    await press(page, 'Enter');
    await waitForText(page, 'poll-vote-status', 'Vote sent');
    await held.waitForAttempts(1);
    expect(held.held()).toBe(1);
    expect(await stack.votes()).toEqual([]);

    // t+30000ms poll_close (advanceTo waits until vote-service applied seq 3): results.
    const emitted = await s.advanceTo(30000);
    expect(emitted.map((e) => [e.seq, e.type])).toEqual([[3, 'poll_close']]);
    await waitForText(page, 'poll-results-label', 'Results');
    expect(await page.$$('button[data-testid^="poll-option--"]')).toHaveLength(0);

    // t+30100ms release: the vote reaches vote-service after the close.
    await s.advanceTo(30100);
    await held.release();
    await waitForText(page, 'poll-vote-status', 'Poll closed: vote not counted');
    expect(held.attempts).toHaveLength(1);
    expect(held.attempts[0]!.status).toBe(409);
    const statuses = (await recorderLog(page)).voteStatuses.map((v) => v.text);
    expect(statuses).not.toContain('Voted');
    expect(await stack.votes()).toEqual([]);
    expect((await stack.poll('poll-1')).total).toBe(0);
    for (const option of ['option-a', 'option-b', 'option-c']) {
      expect(await textOf(page, `poll-count--${option}`)).toBe('0');
    }
  },
);
