/**
 * test-plan/scenarios/VOTE-001.yaml: a member votes once on the open poll and
 * the vote is counted once.
 */
import {
  countTestId,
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
import { watchVotes } from '../harness/votes';

e2eTest(
  'VOTE-001: A member votes once on the open poll and the vote is counted once',
  async (t) => {
    const s = await t.startSession({ scenario: 'vote-003-poll-on-ad-break-end' });
    const { page, stack } = s;
    // Precondition: an ad break is playing; vote-service has no vote for poll-1.
    await waitForTestId(page, 'ad-overlay');
    expect(await stack.votes()).toEqual([]);
    const votes = await watchVotes(page, { hold: false });

    // t+0ms ad_break_end and poll_open (one tick: one advance; wait-for-seq 2 inside advanceTo).
    const emitted = await s.advanceTo(0);
    expect(emitted.map((e) => [e.seq, e.type])).toEqual([
      [1, 'ad_break_end'],
      [2, 'poll_open'],
    ]);
    await waitForGone(page, 'ad-overlay');
    await waitForTestId(page, 'poll-panel');
    expect(await textOf(page, 'poll-count--option-b')).toBe('0');
    expect(await textOf(page, 'poll-vote-status')).toBe('');

    // t+2000ms vote option-b: D-pad to poll-option--option-b, then OK.
    await s.advanceTo(2000);
    await waitForFocus(page, 'poll-option--option-a');
    await press(page, 'ArrowDown');
    await waitForFocus(page, 'poll-option--option-b');
    await press(page, 'Enter');
    await waitForText(page, 'poll-vote-status', 'Voted');
    const statuses = (await recorderLog(page)).voteStatuses
      .map((v) => v.text)
      .filter((v) => v !== '');
    expect(statuses).toEqual(['Vote sent', 'Voted']);
    await waitForText(page, 'poll-count--option-b', '1');
    const counted = await stack.votes();
    expect(counted).toHaveLength(1);
    expect(counted[0]).toMatchObject({
      member_id: 'member-a',
      poll_id: 'poll-1',
      option_id: 'option-b',
    });

    // t+2500ms the member tries option-c: no second vote.
    await s.advanceTo(2500);
    await press(page, 'ArrowDown');
    await waitForFocus(page, 'poll-option--option-c');
    await press(page, 'Enter');
    await nextFrame(page);
    expect(await textOf(page, 'poll-vote-status')).toBe('Voted');
    expect(await textOf(page, 'poll-count--option-c')).toBe('0');
    expect(await textOf(page, 'poll-count--option-b')).toBe('1');
    expect(votes.attempts).toHaveLength(1);
    expect(await stack.votes()).toHaveLength(1);
    expect(await countTestId(page, 'poll-panel')).toBe(1);
  },
);
