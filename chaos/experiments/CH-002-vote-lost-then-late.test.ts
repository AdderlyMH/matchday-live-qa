/**
 * CH-002: the vote request never reaches vote-service, then a retry reaches it
 * late, after the client gave up on that try.
 *
 * Risk:       R-03 (reconnect during a vote).
 * Hypothesis: whatever happens to the tries in the network, a vote attempt
 *             (one Idempotency-Key) is counted exactly once: the request that
 *             was reset counts nothing, the late one is the only vote, and the
 *             client's next retry gets the replay of that vote.
 * Fault:      try 1: reset_peer (timeout 0) on the vote proxy's upstream
 *             stream: the request is reset before any byte reaches the server.
 *             try 2: latency 1500 ms on the upstream stream, with a client
 *             timeout of 500 ms: the client gives up, the request still arrives
 *             about a second later. The experiment waits (bounded) until the
 *             late vote is in the log, then removes the toxic. try 3: no fault.
 * Expected:   after try 1 the log has no vote for the member; try 2 times out
 *             and its vote arrives later; try 3 is a 200 replay of that vote;
 *             one vote per member; tally = vote log.
 * A failure means: a reset or a late request counts a second vote, or loses
 *             the vote (product); or the toxics did not act as described (a
 *             reset that reached the server, a late request that never arrived:
 *             environment, Toxiproxy behaviour).
 */
import { countsFromLog, sameVote } from '../src/harness/control';
import { Experiment } from '../src/harness/experiment';
import { openPoll } from '../src/harness/scenes';
import { countBy } from '../src/harness/stats';
import { pollUntil } from '../src/harness/wait';
import { VoteProtocolClient } from '../src/protocol/vote-protocol-client';
import type { VoteResult } from '../src/protocol/vote-protocol-client';
import { VOTE_PROXY } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

const MEMBERS = 5;
const LATE_BY_MS = 1_500;
const CLIENT_TIMEOUT_MS = 500;

const ex = new Experiment({
  id: 'CH-002',
  risk: 'R-03',
  hypothesis:
    'A vote reset before it reaches the server, then delivered late after the client gave up, is counted exactly once and the next retry gets the replay.',
  fault: `reset_peer upstream (try 1), latency ${LATE_BY_MS} ms upstream with a ${CLIENT_TIMEOUT_MS} ms client timeout (try 2)`,
});

beforeAll(() => ex.assertClean());

test('CH-002: a vote reset before the server, then delivered late, is counted once', async () => {
  const run = await openPoll(ex.liveSim, ex.vote);
  const client = new VoteProtocolClient({
    url: ex.stack.voteProxy,
    requestTimeoutMs: CLIENT_TIMEOUT_MS,
    maxTries: 3,
    backoff: { initialMs: 20, maxMs: 200 },
  });

  const results: VoteResult[] = [];
  const storedAfterReset: number[] = [];
  const lateArrivalMs: number[] = [];
  for (let i = 1; i <= MEMBERS; i += 1) {
    const memberId = `ch002-r${run}-m${i}`;
    const mine = async (): Promise<number> =>
      (await ex.vote.votes()).filter((v) => v.member_id === memberId).length;
    const result = await withToxics(ex.toxiproxy, async (scope) => {
      await scope.add(VOTE_PROXY, {
        name: 'ch002-reset-request',
        type: 'reset_peer',
        stream: 'upstream',
        attributes: { timeout: 0 },
      });
      return client.vote(
        { pollId: 'poll-1', memberId, optionId: 'option-c' },
        {
          beforeRetry: async (failed) => {
            if (failed.n === 1) {
              storedAfterReset.push(await mine());
              await scope.remove(VOTE_PROXY, 'ch002-reset-request');
              await scope.add(VOTE_PROXY, {
                name: 'ch002-late-request',
                type: 'latency',
                stream: 'upstream',
                attributes: { latency: LATE_BY_MS },
              });
              return;
            }
            // Try 2 timed out on the client; its request is still on its way.
            const since = Date.now();
            await pollUntil(async () => ((await mine()) === 1 ? true : undefined), {
              timeoutMs: 10_000,
              intervalMs: 50,
              what: `the late vote of ${memberId} to reach the log`,
            });
            lateArrivalMs.push(failed.ms + (Date.now() - since));
            await scope.remove(VOTE_PROXY, 'ch002-late-request');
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
    'try_errors',
    countBy(
      results.flatMap((r) => r.tries),
      (t) => `try${t.n}:${t.error ?? t.status}`,
    ),
  );
  ex.note('stored_after_reset', storedAfterReset);
  ex.note('late_arrival_ms_after_send', lateArrivalMs);
  ex.note('vote_log', votes.length);
  ex.note('poll_total', poll.total);

  expect(storedAfterReset).toEqual(Array.from({ length: MEMBERS }, () => 0));
  for (const result of results) {
    expect(result.tries.map((t) => t.error ?? t.status)).toEqual([
      expect.stringMatching(/^network:/),
      'timeout',
      200,
    ]);
    expect(result.outcome).toMatchObject({ kind: 'accepted', replay: true });
    const stored = votes.filter((v) => v.member_id === result.request.memberId);
    expect(stored).toHaveLength(1);
    if (result.outcome.kind === 'accepted' && stored[0]) {
      expect(stored[0].idempotency_key).toBe(result.key);
      expect(sameVote(stored[0], result.outcome.vote)).toBe(true);
    }
  }
  expect(votes).toHaveLength(MEMBERS);
  expect(poll.total).toBe(MEMBERS);
  expect(poll.counts).toEqual(countsFromLog(votes, poll));
});
