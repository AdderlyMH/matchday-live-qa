/**
 * A member votes through tv-web's UI and the answer is lost after vote-service
 * committed the vote (CH-104, and CH-106 with a skewed device clock): the
 * shared scene and its numbers. The checks stay in the experiments.
 */
import {
  press,
  recorderLog,
  waitForFocus,
  waitForGone,
  waitForTestId,
  waitForText,
  watchVotes,
} from '@matchday/tv-web-e2e';
import type { Vote, VoteAttempt } from '@matchday/tv-web-e2e';
import type { Experiment } from '../harness/experiment';
import { VOTE_PROXY } from '../stack/stack';
import { withToxics } from '../toxiproxy/guard';
import { measuredSkew, readPageClock } from './clock-skew';
import type { BrowserTestContext } from './harness';

export interface LostVoteOutcome {
  attempts: VoteAttempt[];
  /** Votes vote-service had stored for the member when the first attempt failed. */
  storedWhenFirstFailed: number;
  /** Votes vote-service counts for the member at the end. */
  counted: Vote[];
  voteStatuses: string[];
  finalStatus: string | null;
  /** The device clock offset each source in the page showed (null without a skew). */
  skewMeasured: Record<string, number> | null;
}

export async function voteWithLostAnswer(
  t: BrowserTestContext,
  ex: Experiment,
  options: { member: string; skewMs?: number },
): Promise<LostVoteOutcome> {
  const s = await t.open({
    scenario: 'vote-003-poll-on-ad-break-end',
    member: options.member,
    ...(options.skewMs ? { skewMs: options.skewMs } : {}),
  });
  const { page, stack } = s;
  const skewMeasured = options.skewMs
    ? measuredSkew(await readPageClock(page), options.skewMs, 1_500)
    : null;
  const votes = await watchVotes(page, { hold: false });
  await s.advanceTo(0);
  await waitForGone(page, 'ad-overlay');
  await waitForTestId(page, 'poll-panel');
  await waitForFocus(page, 'poll-option--option-a');
  await s.advanceTo(2000);

  let storedWhenFirstFailed = -1;
  await withToxics(ex.toxiproxy, async (scope) => {
    // The first byte of vote-service's answer resets the connection: the vote is
    // committed, the answer never reaches the browser.
    await scope.add(VOTE_PROXY, {
      name: 'lost-vote-answer',
      type: 'reset_peer',
      stream: 'downstream',
      attributes: { timeout: 0 },
    });
    await press(page, 'ArrowDown');
    await waitForFocus(page, 'poll-option--option-b');
    await press(page, 'Enter');
    await votes.waitUntil(
      (all) => all[0] !== undefined && (all[0].status !== null || all[0].failure !== null),
      'the first vote attempt to fail',
    );
    storedWhenFirstFailed = (await stack.votes()).filter(
      (v) => v.member_id === options.member,
    ).length;
    await scope.remove(VOTE_PROXY, 'lost-vote-answer');
  });

  await waitForText(page, 'poll-vote-status', 'Voted');
  await votes.waitUntil(
    (all) => all.length >= 2 && all.at(-1)!.status !== null && all.at(-1)!.status! < 300,
    'an answered retry',
  );
  const log = await recorderLog(page);
  return {
    attempts: [...votes.attempts],
    storedWhenFirstFailed,
    counted: (await stack.votes()).filter((v) => v.member_id === options.member),
    voteStatuses: log.voteStatuses.map((v) => v.text).filter((v) => v !== ''),
    finalStatus: log.voteStatuses.at(-1)?.text ?? null,
    skewMeasured,
  };
}

/** The numbers both experiments report. */
export function lostVoteNumbers(outcome: LostVoteOutcome): Record<string, unknown> {
  return {
    attempts: outcome.attempts.map((a) => ({
      status: a.status,
      replay: a.idempotentReplay,
      failure: a.failure,
    })),
    same_key: new Set(outcome.attempts.map((a) => a.idempotencyKey)).size === 1,
    stored_when_first_failed: outcome.storedWhenFirstFailed,
    counted: outcome.counted.length,
    vote_statuses: outcome.voteStatuses,
    skew_measured_ms: outcome.skewMeasured,
  };
}

/** The checks CH-104 and CH-106 share. */
export function expectLostVoteRecovered(outcome: LostVoteOutcome): void {
  const [first, ...rest] = outcome.attempts;
  expect(first).toBeDefined();
  expect(first!.status === null || first!.status >= 500).toBe(true);
  expect(outcome.storedWhenFirstFailed).toBe(1); // committed before the answer was lost
  expect(rest.length).toBeGreaterThanOrEqual(1);
  expect(outcome.attempts.at(-1)).toMatchObject({ status: 200, idempotentReplay: true });
  expect(new Set(outcome.attempts.map((a) => a.idempotencyKey)).size).toBe(1);
  expect(outcome.counted).toHaveLength(1);
  expect(outcome.counted[0]).toMatchObject({
    option_id: 'option-b',
    idempotency_key: first!.idempotencyKey,
  });
  expect(outcome.voteStatuses).toEqual(['Vote sent', 'Voted']);
  expect(outcome.finalStatus).toBe('Voted');
}
