/**
 * CH-001: the vote's answer is lost after vote-service committed it.
 *
 * Risk:       R-03 (reconnect during a vote: lost, counted twice, or "voted" with no vote).
 * Hypothesis: when the connection is reset after the request reached
 *             vote-service, the client's retry with the same Idempotency-Key
 *             gets the replay (200, Idempotent-Replay: true, the same vote),
 *             exactly one vote is counted, and the tally and the vote log agree.
 * Fault:      reset_peer (timeout 0) on the vote proxy's downstream stream: the
 *             request goes through, the first byte of the answer triggers a TCP
 *             reset, so the client sees a network error and no answer. The
 *             toxic is removed before the retry (the network comes back).
 * Expected:   try 1 = network error, the vote is already in the log at that
 *             moment; try 2 = 200 replay with the stored vote; one vote per
 *             member; GET /polls/poll-1 counts = counts from the vote log.
 * A failure means: a lost answer makes a retry count twice (product: idempotency
 *             broken under a real network reset), or the client shows a vote the
 *             server does not have; or, if try 1 got an answer, the toxic did not
 *             act as described (test or environment: Toxiproxy behaviour changed).
 */
import { countBy } from '../src/harness/stats';
import { Experiment } from '../src/harness/experiment';
import { countsFromLog, sameVote } from '../src/harness/control';
import { openPoll } from '../src/harness/scenes';
import { VOTE_PROXY } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';
import { VoteProtocolClient } from '../src/protocol/vote-protocol-client';
import type { VoteResult } from '../src/protocol/vote-protocol-client';

const MEMBERS = 10;

const ex = new Experiment({
  id: 'CH-001',
  risk: 'R-03',
  hypothesis:
    'A vote whose answer is lost after commit is retried with the same key, gets the replay, and is counted exactly once; tally = vote log.',
  fault: 'reset_peer downstream on the vote proxy (answer lost), removed before the retry',
});

beforeAll(() => ex.assertClean());

test('CH-001: a vote whose answer is lost is counted once and the retry gets the replay', async () => {
  const run = await openPoll(ex.liveSim, ex.vote);
  const client = new VoteProtocolClient({
    url: ex.stack.voteProxy,
    requestTimeoutMs: 5_000,
    maxTries: 3,
    backoff: { initialMs: 20, maxMs: 200 },
  });

  const results: VoteResult[] = [];
  const storedBeforeRetry: number[] = [];
  for (let i = 1; i <= MEMBERS; i += 1) {
    const memberId = `ch001-r${run}-m${i}`;
    const result = await withToxics(ex.toxiproxy, async (scope) => {
      await scope.add(VOTE_PROXY, {
        name: 'ch001-lose-answer',
        type: 'reset_peer',
        stream: 'downstream',
        attributes: { timeout: 0 },
      });
      return client.vote(
        { pollId: 'poll-1', memberId, optionId: i % 2 === 0 ? 'option-a' : 'option-b' },
        {
          beforeRetry: async () => {
            // The answer was lost: was the vote committed before the network came back?
            storedBeforeRetry.push(
              (await ex.vote.votes()).filter((v) => v.member_id === memberId).length,
            );
            await scope.remove(VOTE_PROXY, 'ch001-lose-answer');
          },
        },
      );
    });
    results.push(result);
  }

  const votes = (await ex.vote.votes()).filter((v) => v.poll_id === 'poll-1');
  const poll = await ex.vote.poll('poll-1');
  ex.note('members', MEMBERS);
  ex.note(
    'first_try_errors',
    countBy(results, (r) => r.tries[0]?.error ?? 'answered'),
  );
  ex.note(
    'tries_per_vote',
    countBy(results, (r) => String(r.tries.length)),
  );
  ex.note(
    'replays',
    results.filter((r) => r.outcome.kind === 'accepted' && r.outcome.replay).length,
  );
  ex.note('stored_before_retry', storedBeforeRetry);
  ex.note('vote_log', votes.length);
  ex.note('poll_total', poll.total);

  for (const result of results) {
    expect(result.tries).toHaveLength(2);
    expect(result.tries[0]).toMatchObject({
      status: null,
      error: expect.stringMatching(/^network:/),
    });
    expect(result.outcome).toMatchObject({ kind: 'accepted', replay: true });
    const mine = votes.filter((v) => v.member_id === result.request.memberId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.idempotency_key).toBe(result.key);
    if (result.outcome.kind === 'accepted' && mine[0]) {
      expect(sameVote(mine[0], result.outcome.vote)).toBe(true);
    }
  }
  // Each answer was lost after commit, not before.
  expect(storedBeforeRetry).toEqual(Array.from({ length: MEMBERS }, () => 1));
  // Exactly one vote per member, and tally = vote log.
  expect(votes).toHaveLength(MEMBERS);
  expect(poll.total).toBe(MEMBERS);
  expect(poll.counts).toEqual(countsFromLog(votes, poll));
});
