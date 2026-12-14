export type Cancel = () => void;

/**
 * Runs work later. Injected everywhere timing matters (reconnect backoff, gap
 * timeout, vote retries, batching to frames) so tests step it by hand and
 * never wait on real time.
 */
export interface Scheduler {
  /** Runs `task` after `delayMs` ms. */
  schedule(delayMs: number, task: () => void): Cancel;
  /** Runs `task` before the next paint, so everything queued until then renders once. */
  frame(task: () => void): Cancel;
}

/** The browser APIs the real scheduler needs (a window, or a fake in tests). */
export interface TimerHost {
  setTimeout(task: () => void, ms: number): number;
  clearTimeout(id: number): void;
  requestAnimationFrame(task: () => void): number;
  cancelAnimationFrame(id: number): void;
}

export function browserScheduler(host: TimerHost): Scheduler {
  return {
    schedule(delayMs, task) {
      const id = host.setTimeout(task, delayMs);
      return () => host.clearTimeout(id);
    },
    frame(task) {
      const id = host.requestAnimationFrame(() => task());
      return () => host.cancelAnimationFrame(id);
    },
  };
}

export const BACKOFF_START_MS = 250;
export const BACKOFF_MAX_MS = 5000;

/** Delay before the n-th retry in a row (0-based): 250 ms, doubling, capped at 5 s. */
export function backoffDelay(attempt: number): number {
  return Math.min(BACKOFF_START_MS * 2 ** attempt, BACKOFF_MAX_MS);
}
