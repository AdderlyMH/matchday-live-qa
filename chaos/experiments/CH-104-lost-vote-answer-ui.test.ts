/**
 * CH-104: a vote through the real UI whose answer is lost.
 *
 * Risk:       R-03 (a reconnect during a vote: the vote is lost, counted twice,
 *             or the UI says "voted" when the server has none).
 * Hypothesis: when vote-service commits the vote and the connection is reset
 *             before its answer reaches the browser, tv-web retries with the same
 *             Idempotency-Key, gets the 200 replay, and ends on "Voted"; vote-
 *             service counts exactly one vote, with that key; the UI shows
 *             "Vote sent" then "Voted", never "Could not send vote".
 * Fault:      reset_peer (timeout 0) on the vote proxy's downstream stream while
 *             the member presses OK: the first byte of the answer resets the
 *             connection (vite preview answers the browser with an error); the
 *             toxic is removed once the first attempt has failed. It also resets
 *             the tally push socket, which tv-web reconnects.
 * Expected:   attempt 1 failed (no status, or 5xx) with the vote already stored;
 *             the last attempt 200 with Idempotent-Replay; every attempt the same
 *             key; one vote counted with that key; statuses Vote sent, Voted.
 * A failure means: tv-web shows a wrong vote state or sends a second key after a
 *             lost answer (product, R-03); a vote counted twice (product,
 *             vote-service); the first attempt answered (test or environment:
 *             the toxic did not act as in 6A's CH-001).
 */
import { browserStackFromEnv, browserTest } from '../src/browser/harness';
import {
  expectLostVoteRecovered,
  lostVoteNumbers,
  voteWithLostAnswer,
} from '../src/browser/lost-vote';
import { Experiment } from '../src/harness/experiment';

const ex = new Experiment({
  id: 'CH-104',
  risk: 'R-03',
  hypothesis:
    'A UI vote whose answer is lost after commit ends on Voted, counted once, and the retry used the same Idempotency-Key.',
  fault:
    'reset_peer downstream on the vote proxy while the member votes, removed after the first attempt failed',
});
const stack = browserStackFromEnv();

beforeAll(() => ex.assertClean());

browserTest(
  'CH-104: a UI vote whose answer is lost ends on Voted, counted once, with one Idempotency-Key',
  stack,
  async (t) => {
    const outcome = await voteWithLostAnswer(t, ex, { member: 'ch104-member' });
    for (const [key, value] of Object.entries(lostVoteNumbers(outcome))) ex.note(key, value);
    expectLostVoteRecovered(outcome);
  },
);
