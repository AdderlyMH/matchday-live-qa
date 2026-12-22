/**
 * Waiting on a condition with a deadline (CLAUDE.md rule 4: never a fixed
 * sleep). The check runs again every `intervalMs` until it returns a value
 * or the deadline passes; the timeout error says what was awaited and what
 * the last check saw. The same shape as chaos/src/harness/wait.ts.
 */
export class ConditionTimeoutError extends Error {
  constructor(what: string, timeoutMs: number, last: string) {
    super(`${what}: not within ${timeoutMs / 1000} s (last: ${last})`);
    this.name = 'ConditionTimeoutError';
  }
}

export interface PollOptions {
  what: string;
  timeoutMs: number;
  intervalMs: number;
  /** Injected in unit tests. */
  clock?: () => number;
  pause?: (ms: number) => Promise<void>;
}

export async function pollUntil<T>(
  check: () => Promise<{ value: T } | { last: string }>,
  options: PollOptions,
): Promise<T> {
  const clock = options.clock ?? Date.now;
  const pause =
    options.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = clock() + options.timeoutMs;
  for (;;) {
    let last: string;
    try {
      const result = await check();
      if ('value' in result) return result.value;
      last = result.last;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (clock() >= deadline) throw new ConditionTimeoutError(options.what, options.timeoutMs, last);
    await pause(options.intervalMs);
  }
}
