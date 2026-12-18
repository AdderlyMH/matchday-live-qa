/**
 * CH-003: a burst of 1,000 votes at poll open over a slow network.
 *
 * Risk:       R-09 (a burst at poll open causes timeouts, lost votes or wrong tallies).
 * Hypothesis: 1,000 members voting at once, each over its own connection with
 *             200 ms added latency each way and a bandwidth limit, are all
 *             counted exactly once: total = accepted votes, no member counted
 *             twice, and the final pushed tally = GET /polls/poll-1 = the vote
 *             log. The latency stays within the bound measured below.
 * Fault:      on the vote proxy, for every connection (the votes and the tally
 *             push): latency 200 ms downstream and 200 ms upstream, bandwidth
 *             16 KB/s each way. Toxiproxy applies both per connection.
 * Expected:   every attempt ends accepted (201, or a 200 replay after a
 *             retry); vote log = 1,000 distinct members; counts agree in three
 *             places; p95 and max of the attempt time under the bounds; no
 *             attempt gives up.
 * Bounds:     set from measured runs with margin; the measured numbers are in
 *             docs/adr/0014-chaos-toxiproxy.md. Re-measure before changing them;
 *             never widen them to get green (CLAUDE.md rule 7).
 * A failure means: votes lost or doubled under load (product); tallies that
 *             disagree (product); attempts slower than the bound (product, or
 *             environment if the runner is overloaded: compare the compose logs
 *             and the try errors before labelling).
 */
import { countsFromLog } from '../src/harness/control';
import { Experiment } from '../src/harness/experiment';
import { closePoll, openPoll } from '../src/harness/scenes';
import { countBy, distribution } from '../src/harness/stats';
import { TallyProtocolClient } from '../src/protocol/tally-protocol-client';
import { VoteProtocolClient } from '../src/protocol/vote-protocol-client';
import type { VoteResult } from '../src/protocol/vote-protocol-client';
import { toWs, VOTE_PROXY } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

const MEMBERS = 1_000;
const LATENCY_MS = 200;
const RATE_KB_S = 16;
/**
 * Bounds on one attempt's time (first try to final answer). Measured on
 * 2026-12-17/18, six runs on the Windows dev machine (Docker Desktop): p95
 * 1480-2092 ms, max 1531-2183 ms, no retry, no timeout (ADR 0014, "Measured").
 * About twice the worst run, for slower runners.
 */
const BOUND_P95_MS = 4_000;
const BOUND_MAX_MS = 5_000;

const ex = new Experiment({
  id: 'CH-003',
  risk: 'R-09',
  hypothesis:
    '1,000 votes at poll open over 200 ms latency and a bandwidth limit are each counted once; final pushed tally = GET /polls = vote log; latency within the measured bound.',
  fault: `latency ${LATENCY_MS} ms and bandwidth ${RATE_KB_S} KB/s, both ways, on every vote-proxy connection`,
});

beforeAll(() => ex.assertClean());

test('CH-003: 1,000 votes at poll open over a slow network are each counted once and the tallies agree', async () => {
  const run = await openPoll(ex.liveSim, ex.vote);

  const tally = new TallyProtocolClient({
    url: toWs(ex.stack.voteProxy),
    reconnect: { initialMs: 100, maxMs: 1_000 },
  });
  const client = new VoteProtocolClient({
    url: ex.stack.voteProxy,
    requestTimeoutMs: 5_000,
    maxTries: 4,
    backoff: { initialMs: 100, maxMs: 1_000 },
  });

  let results: VoteResult[];
  let wallMs = 0;
  try {
    results = await withToxics(ex.toxiproxy, async (scope) => {
      for (const stream of ['downstream', 'upstream'] as const) {
        await scope.add(VOTE_PROXY, {
          name: `ch003-latency-${stream}`,
          type: 'latency',
          stream,
          attributes: { latency: LATENCY_MS, jitter: 0 },
        });
        await scope.add(VOTE_PROXY, {
          name: `ch003-bandwidth-${stream}`,
          type: 'bandwidth',
          stream,
          attributes: { rate: RATE_KB_S },
        });
      }
      tally.start();
      await tally.waitFor(() => tally.tally('poll-1')?.state === 'open', {
        timeoutMs: 10_000,
        what: 'the tally push to show poll-1 open',
      });

      // Everyone votes at once, the moment the poll is open.
      const started = Date.now();
      const all = await Promise.all(
        Array.from({ length: MEMBERS }, (_, i) =>
          client.vote({
            pollId: 'poll-1',
            memberId: `ch003-r${run}-m${String(i + 1).padStart(4, '0')}`,
            optionId: ['option-a', 'option-b', 'option-c'][i % 3] as string,
          }),
        ),
      );
      wallMs = Date.now() - started;

      // The poll closes; the last pushed tally is final.
      await closePoll(ex.liveSim, ex.vote, run);
      await tally.waitFor(() => tally.tally('poll-1')?.final === true, {
        timeoutMs: 15_000,
        what: 'the final tally of poll-1',
      });
      return all;
    });
  } finally {
    tally.stop();
  }

  const accepted = results.filter((r) => r.outcome.kind === 'accepted');
  const votes = (await ex.vote.votes()).filter((v) => v.poll_id === 'poll-1');
  const poll = await ex.vote.poll('poll-1');
  const pushed = tally.tally('poll-1');
  const latency = distribution(results.map((r) => r.totalMs));
  const tries = results.flatMap((r) => r.tries);

  ex.note('members', MEMBERS);
  ex.note('wall_ms', wallMs);
  ex.note('attempt_ms', latency);
  ex.note('first_try_ms', distribution(results.map((r) => r.tries[0]?.ms ?? Number.NaN)));
  ex.note(
    'outcomes',
    countBy(results, (r) =>
      r.outcome.kind === 'accepted' && r.outcome.replay ? 'accepted-replay' : r.outcome.kind,
    ),
  );
  ex.note(
    'tries_per_vote',
    countBy(results, (r) => String(r.tries.length)),
  );
  ex.note(
    'try_errors',
    countBy(
      tries.filter((t) => t.error !== null),
      (t) => t.error ?? '',
    ),
  );
  ex.note('timeouts', tries.filter((t) => t.error === 'timeout').length);
  ex.note('vote_log', votes.length);
  ex.note('poll_total', poll.total);
  ex.note('pushed_final', pushed ?? null);
  ex.note('tally_messages', tally.records.length);
  ex.note('tally_stale_dropped', tally.stale);
  ex.note('bounds_ms', { p95: BOUND_P95_MS, max: BOUND_MAX_MS });

  // Correctness first: every vote counted once, three views agree.
  expect(countBy(results, (r) => r.outcome.kind)).toEqual({ accepted: MEMBERS });
  expect(new Set(votes.map((v) => v.member_id)).size).toBe(votes.length);
  expect(votes).toHaveLength(accepted.length);
  expect(poll.total).toBe(accepted.length);
  for (const result of accepted) {
    if (result.outcome.kind !== 'accepted') continue;
    const { vote_id: voteId } = result.outcome.vote;
    expect(
      votes.filter((v) => v.vote_id === voteId && v.idempotency_key === result.key),
    ).toHaveLength(1);
  }
  expect(poll.counts).toEqual(countsFromLog(votes, poll));
  expect(pushed).toMatchObject({
    final: true,
    counts: poll.counts,
    total: poll.total,
    version: poll.version,
  });
  expect(tally.invalid).toBe(0);
  // Then the measured bound.
  expect(latency.p95).toBeLessThanOrEqual(BOUND_P95_MS);
  expect(latency.max).toBeLessThanOrEqual(BOUND_MAX_MS);
});
