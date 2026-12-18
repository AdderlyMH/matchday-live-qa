/**
 * CH-106: CH-104's lost vote answer on a device whose clock is 5 minutes fast.
 *
 * Risks:      R-05 (device clock skew) together with R-03 (a lost vote answer).
 * Hypothesis: a wrong device clock changes nothing in the retry: with the clock
 *             +5 min, tv-web still retries with the same Idempotency-Key, gets
 *             the replay, ends on "Voted", and vote-service counts one vote.
 *             Its retry backoff runs on timers, not on the wall clock, and the
 *             key does not depend on the time (ADR 0004: 128 random bits).
 * Fault:      the device clock +5 min (as in CH-101) and reset_peer on the vote
 *             proxy's downstream stream during the vote (as in CH-104).
 * Expected:   exactly CH-104's outcome.
 * A failure means: the vote retry or its key depends on the device clock
 *             (product, R-05/R-03), for example a backoff measured with Date.now
 *             that never fires or fires at once when the clock is off.
 */
import { browserStackFromEnv, browserTest } from '../src/browser/harness';
import {
  expectLostVoteRecovered,
  lostVoteNumbers,
  voteWithLostAnswer,
} from '../src/browser/lost-vote';
import { Experiment } from '../src/harness/experiment';

const SKEW_MS = 5 * 60_000;

const ex = new Experiment({
  id: 'CH-106',
  risk: 'R-05, R-03',
  hypothesis:
    'With the device clock +5 min, a UI vote whose answer is lost still ends on Voted, counted once, with one Idempotency-Key (same as CH-104).',
  fault: 'device clock +5 min and reset_peer downstream on the vote proxy during the vote',
});
const stack = browserStackFromEnv();

beforeAll(() => ex.assertClean());

browserTest(
  'CH-106: with the device clock 5 minutes fast, a UI vote whose answer is lost still ends on Voted, counted once',
  stack,
  async (t) => {
    const outcome = await voteWithLostAnswer(t, ex, { member: 'ch106-member', skewMs: SKEW_MS });
    for (const [key, value] of Object.entries(lostVoteNumbers(outcome))) ex.note(key, value);
    expect(outcome.skewMeasured?.dateNow).toBeGreaterThan(SKEW_MS - 1_500);
    expectLostVoteRecovered(outcome);
  },
);
