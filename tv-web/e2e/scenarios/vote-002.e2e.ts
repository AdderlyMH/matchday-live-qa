/**
 * test-plan/scenarios/VOTE-002.yaml: the answer to a vote is lost; the retry
 * with the same key ends on Voted, counted once.
 */
import {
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
  'VOTE-002: The answer to a vote is lost; the retry with the same key ends on Voted, counted once',
  async (t) => {
    const s = await t.startSession({ scenario: 'vote-003-poll-on-ad-break-end' });
    const { page, stack } = s;
    expect(await stack.votes()).toEqual([]);
    const votes = await watchVotes(page, { hold: false });

    // t+0ms ad_break_end, poll_open
    await s.advanceTo(0);
    await waitForGone(page, 'ad-overlay');
    await waitForTestId(page, 'poll-panel');

    // t+1000ms fail-next: the next vote is committed, then its connection is dropped.
    await s.advanceTo(1000);
    await stack.failNext(1, 'drop_response_after_commit');
    expect(await textOf(page, 'poll-vote-status')).toBe('');

    // t+2000ms vote option-b
    await s.advanceTo(2000);
    await waitForFocus(page, 'poll-option--option-a');
    await press(page, 'ArrowDown');
    await waitForFocus(page, 'poll-option--option-b');
    await press(page, 'Enter');
    await waitForText(page, 'poll-vote-status', 'Voted');

    // "Vote sent" while the first attempt had no answer, then "Voted"; never "Could not send vote".
    const statuses = (await recorderLog(page)).voteStatuses
      .map((v) => v.text)
      .filter((v) => v !== '');
    expect(statuses).toEqual(['Vote sent', 'Voted']);

    // Two attempts with the same Idempotency-Key; the first got no vote-service answer, the retry a 200 replay.
    await votes.waitUntil((all) => all.length === 2 && all[1]!.status !== null, 'answered retry');
    expect(votes.attempts).toHaveLength(2);
    const [first, retry] = votes.attempts;
    expect(first!.idempotencyKey).toEqual(expect.any(String));
    expect(retry!.idempotencyKey).toBe(first!.idempotencyKey);
    expect(first!.status === null || first!.status >= 500).toBe(true);
    expect(retry).toMatchObject({ status: 200, idempotentReplay: true });

    const counted = await stack.votes();
    expect(counted).toHaveLength(1);
    expect(counted[0]).toMatchObject({
      member_id: 'member-a',
      poll_id: 'poll-1',
      option_id: 'option-b',
      idempotency_key: first!.idempotencyKey,
    });
    await waitForText(page, 'poll-count--option-b', '1');
  },
);
