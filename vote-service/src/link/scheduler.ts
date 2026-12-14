export type Cancel = () => void;

/**
 * Runs a task later. Injected so reconnect timing can be tested without
 * waiting: production uses real timers, tests use a fake they step by hand.
 */
export interface Scheduler {
  schedule(delayMs: number, task: () => void): Cancel;
}

export const realScheduler: Scheduler = {
  schedule(delayMs, task) {
    const handle = setTimeout(task, delayMs);
    handle.unref();
    return () => clearTimeout(handle);
  },
};

export const BACKOFF_START_MS = 250;
export const BACKOFF_MAX_MS = 5000;

/** Reconnect delay for the n-th attempt in a row (0-based): 250 ms, doubling, capped at 5 s. */
export function backoffDelay(attempt: number): number {
  return Math.min(BACKOFF_START_MS * 2 ** attempt, BACKOFF_MAX_MS);
}
