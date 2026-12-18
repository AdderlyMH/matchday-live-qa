/**
 * CH-006: vote-service is restarted during an open poll.
 *
 * Risk:       R-03 (lost or doubled votes across a reconnect), and the restart
 *             half of R-02.
 * Hypothesis: with the file store, votes accepted before the restart are still
 *             counted after it; a vote whose answer was lost before the
 *             restart, retried after it with the same key, is a 200 replay of
 *             the same vote; a member who voted before is 409 already_voted
 *             with a new key; and the tally push resumes with a version not
 *             lower than before.
 * Fault:      `docker compose restart vote-service` (SIGTERM, then a new
 *             process on the same volume) while clients are connected through
 *             the vote proxy; before it, one answer is lost with reset_peer
 *             downstream (as in CH-001) and the client keeps that attempt's key.
 * Expected:   GET /polls/poll-1 and the vote log hold the same VOTES+1 votes
 *             (same vote ids) after the restart; the retry is a replay; the
 *             tally client reconnects on its own and its new tally_snapshot has
 *             version >= the last version before; one more vote after the
 *             restart takes the version one up and is pushed.
 * A failure means: votes or idempotency keys lost or doubled across a restart
 *             (product: file store or resync); a version that goes back (product:
 *             clients would drop real tallies); a restart that does not come back
 *             healthy in time (environment or infra: read the compose logs).
 */
import { countsFromLog } from '../src/harness/control';
import { Experiment } from '../src/harness/experiment';
import { openPoll } from '../src/harness/scenes';
import { pollUntil } from '../src/harness/wait';
import { TallyProtocolClient } from '../src/protocol/tally-protocol-client';
import { VoteProtocolClient } from '../src/protocol/vote-protocol-client';
import { compose, toWs, VOTE_PROXY } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

const VOTES = 30;

const ex = new Experiment({
  id: 'CH-006',
  risk: 'R-03, R-02',
  hypothesis:
    'Votes accepted before a vote-service restart are still counted after it; a retry of a vote sent before the restart is a replay; tally push resumes with a version not lower than before.',
  fault:
    'docker compose restart vote-service during an open poll (file store), with one answer lost before it',
});

beforeAll(() => ex.assertClean());

test('CH-006: a vote-service restart during an open poll keeps every vote, replays an earlier attempt and never lowers the tally version', async () => {
  const run = await openPoll(ex.liveSim, ex.vote);
  const voter = new VoteProtocolClient({
    url: ex.stack.voteProxy,
    requestTimeoutMs: 5_000,
    maxTries: 1,
    backoff: { initialMs: 0, maxMs: 0 },
  });
  const tally = new TallyProtocolClient({
    url: toWs(ex.stack.voteProxy),
    reconnect: { initialMs: 100, maxMs: 1_000 },
  });
  const member = (i: number): string => `ch006-r${run}-m${i}`;

  try {
    tally.start();
    await tally.waitFor(() => tally.tally('poll-1')?.state === 'open', {
      timeoutMs: 10_000,
      what: 'poll-1 open in the tally push',
    });

    // Votes before the restart.
    const before = await Promise.all(
      Array.from({ length: VOTES }, (_, i) =>
        voter.vote({
          pollId: 'poll-1',
          memberId: member(i + 1),
          optionId: ['option-a', 'option-b', 'option-c'][i % 3] as string,
        }),
      ),
    );
    expect(before.map((r) => r.outcome.kind)).toEqual(
      Array.from({ length: VOTES }, () => 'accepted'),
    );

    // One more, whose answer is lost: the client keeps its key for a later retry.
    const lostRequest = { pollId: 'poll-1', memberId: member(VOTES + 1), optionId: 'option-b' };
    const lost = await withToxics(ex.toxiproxy, async (scope) => {
      await scope.add(VOTE_PROXY, {
        name: 'ch006-lose-answer',
        type: 'reset_peer',
        stream: 'downstream',
        attributes: { timeout: 0 },
      });
      return voter.vote(lostRequest);
    });
    expect(lost.outcome).toMatchObject({
      kind: 'gave_up',
      lastError: expect.stringMatching(/^network:/),
    });

    await tally.waitFor(() => tally.tally('poll-1')?.version === VOTES + 1, {
      timeoutMs: 10_000,
      what: `tally version ${VOTES + 1}`,
    });
    const versionBefore = tally.tally('poll-1')?.version ?? -1;
    const votesBefore = await ex.vote.votes();
    const pollBefore = await ex.vote.poll('poll-1');
    const snapshotsBefore = tally.snapshots;

    // The restart.
    const restartStarted = Date.now();
    const restart = await compose(['restart', 'vote-service'], 120_000);
    expect(restart).toMatchObject({ code: 0 });
    await pollUntil(() => ex.vote.health(), {
      timeoutMs: 60_000,
      intervalMs: 250,
      what: 'vote-service healthy after the restart',
    });
    await ex.vote.waitForSeq(2, run);
    const restartMs = Date.now() - restartStarted;
    await tally.waitFor(() => tally.snapshots > snapshotsBefore, {
      timeoutMs: 20_000,
      what: 'the tally push to reconnect after the restart',
    });
    const versionAfterReconnect = tally.tally('poll-1')?.version ?? -1;

    const votesAfter = await ex.vote.votes();
    const pollAfter = await ex.vote.poll('poll-1');

    // The lost attempt, retried with its key after the restart.
    const retried = await voter.vote(lostRequest, { key: lost.key });
    // A member who voted before the restart, with a new attempt (a new key).
    const again = await voter.vote({ pollId: 'poll-1', memberId: member(1), optionId: 'option-c' });
    // A new member after the restart: the push goes on, one version up.
    const fresh = await voter.vote({
      pollId: 'poll-1',
      memberId: member(VOTES + 2),
      optionId: 'option-a',
    });
    await tally.waitFor(() => tally.tally('poll-1')?.version === VOTES + 2, {
      timeoutMs: 10_000,
      what: `tally version ${VOTES + 2}`,
    });
    const pollEnd = await ex.vote.poll('poll-1');
    const votesEnd = (await ex.vote.votes()).filter((v) => v.poll_id === 'poll-1');

    ex.note('votes_before_restart', votesBefore.length);
    ex.note('votes_after_restart', votesAfter.length);
    ex.note('restart_to_healthy_ms', restartMs);
    ex.note('tally_version', {
      before: versionBefore,
      after_reconnect: versionAfterReconnect,
      end: tally.tally('poll-1')?.version,
    });
    ex.note('tally_connections', tally.connections);
    ex.note('tally_closes', tally.closes);
    ex.note('retry_after_restart', {
      status: retried.tries[0]?.status,
      replay: retried.tries[0]?.replay,
    });
    ex.note('again_after_restart', again.outcome);

    // Nothing lost or doubled by the restart.
    expect(votesAfter).toEqual(votesBefore);
    expect(pollAfter).toMatchObject({
      state: 'open',
      total: VOTES + 1,
      counts: pollBefore.counts,
      version: pollBefore.version,
    });
    // The earlier attempt is a replay of the stored vote.
    const stored = votesAfter.find((v) => v.idempotency_key === lost.key);
    expect(stored).toBeDefined();
    expect(retried.outcome).toEqual({
      kind: 'accepted',
      replay: true,
      vote: {
        vote_id: stored?.vote_id,
        poll_id: 'poll-1',
        member_id: lostRequest.memberId,
        option_id: 'option-b',
        accepted_at_seq: stored?.accepted_at_seq,
      },
    });
    expect(again.outcome).toEqual({ kind: 'already_voted', optionId: 'option-a' });
    expect(fresh.outcome).toMatchObject({ kind: 'accepted', replay: false });
    // The push never goes back.
    expect(versionAfterReconnect).toBeGreaterThanOrEqual(versionBefore);
    expect(tally.stale).toBe(0);
    expect(tally.invalid).toBe(0);
    expect(pollEnd.total).toBe(VOTES + 2);
    expect(pollEnd.counts).toEqual(countsFromLog(votesEnd, pollEnd));
    expect(tally.tally('poll-1')).toMatchObject({
      counts: pollEnd.counts,
      total: pollEnd.total,
      version: pollEnd.version,
    });
  } finally {
    tally.stop();
  }
});
