/**
 * Scenes the experiments set with the control APIs, never with time.
 */
import type { LiveEvent } from '../protocol/live-protocol-client';
import type { LiveSimControl, VoteControl } from './control';

/**
 * Loads the VOTE-003 scenario (a new run, which vote-service follows and
 * resets on) and opens poll-1: t+0 emits ad_break_end (seq 1) and poll_open
 * (seq 2). Returns once vote-service has applied both. poll-1 closes only
 * when the clock is advanced to t+30000 ms (seq 3), so it stays open for as
 * long as an experiment needs.
 */
export async function openPoll(liveSim: LiveSimControl, vote: VoteControl): Promise<number> {
  const run = await liveSim.load('vote-003-poll-on-ad-break-end');
  await vote.waitForSeq(0, run);
  await liveSim.advance(0);
  await vote.waitForSeq(2, run);
  return run;
}

/** Closes poll-1 (seq 3) and waits until vote-service has applied the close. */
export async function closePoll(
  liveSim: LiveSimControl,
  vote: VoteControl,
  run: number,
): Promise<void> {
  await liveSim.advance(30_000);
  await vote.waitForSeq(3, run);
}

/**
 * Emits `count` flag_change events (polls.enabled flipped each time) at the
 * current virtual time: a way to make as much traffic on /live as an
 * experiment needs without a scenario of its own.
 */
export async function toggleFlag(liveSim: LiveSimControl, count: number): Promise<void> {
  let enabled = (await liveSim.flags())['polls.enabled'] ?? true;
  for (let i = 0; i < count; i += 1) {
    enabled = !enabled;
    await liveSim.setFlag('polls.enabled', enabled);
  }
}

/** Seq numbers must go 1, 2, 3 … with no gap and no repeat from `firstSeq`. */
export function strictlyIncreasingFrom(events: readonly LiveEvent[], firstSeq: number): boolean {
  return events.every((event, index) => event.seq === firstSeq + index);
}
