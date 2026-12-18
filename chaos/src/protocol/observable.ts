/**
 * Condition waits for the protocol clients: `waitFor` resolves the moment a
 * predicate over the client's state holds, checked after every change, and
 * rejects when its bound runs out. The bound only stops a hang; the wait is the
 * condition (CLAUDE.md rule 4).
 */
export class WaitTimeoutError extends Error {
  constructor(what: string, timeoutMs: number, detail: string) {
    super(`timed out after ${timeoutMs} ms waiting for ${what}${detail ? `\n${detail}` : ''}`);
    this.name = 'WaitTimeoutError';
  }
}

export interface WaitOptions {
  timeoutMs: number;
  /** For the error message: what was awaited. */
  what: string;
}

export abstract class Observable {
  private readonly listeners = new Set<() => void>();

  /** A short dump of the state, added to a wait's timeout error. */
  protected abstract describeState(): string;

  protected changed(): void {
    for (const listener of [...this.listeners]) listener();
  }

  waitFor(predicate: () => boolean, options: WaitOptions): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const check = (): void => {
        if (!predicate()) return;
        done();
        resolve();
      };
      const timer = setTimeout(() => {
        done();
        reject(new WaitTimeoutError(options.what, options.timeoutMs, this.describeState()));
      }, options.timeoutMs);
      const done = (): void => {
        clearTimeout(timer);
        this.listeners.delete(check);
      };
      this.listeners.add(check);
    });
  }
}
