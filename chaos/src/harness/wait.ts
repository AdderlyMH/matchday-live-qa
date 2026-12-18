/**
 * Bounded waits on server-side conditions the experiments cannot subscribe
 * to (a service's health after a restart, a vote appearing in the log). The
 * check runs, and between checks the wait yields for `intervalMs`; the bound
 * stops a hang. This is a wait on a condition, not a fixed sleep: it returns
 * the moment the condition holds (CLAUDE.md rule 4). Prefer a server-side wait
 * (vote-service `wait-for-seq`) or a client `waitFor` where one exists.
 */
export interface PollOptions {
  timeoutMs: number;
  intervalMs: number;
  what: string;
}

export class ConditionTimeoutError extends Error {
  constructor(what: string, timeoutMs: number, last: string) {
    super(`timed out after ${timeoutMs} ms waiting for ${what}; last check: ${last}`);
    this.name = 'ConditionTimeoutError';
  }
}

/**
 * Calls `check` until it returns a value other than undefined, and returns
 * that value. A check that throws counts as "not yet" (a restarting service
 * refuses connections); its error is kept for the timeout message.
 */
export async function pollUntil<T>(
  check: () => Promise<T | undefined>,
  options: PollOptions,
): Promise<T> {
  const deadline = Date.now() + options.timeoutMs;
  let last: string;
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined) return value;
      last = 'condition not met';
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() >= deadline)
      throw new ConditionTimeoutError(options.what, options.timeoutMs, last);
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs));
  }
}
