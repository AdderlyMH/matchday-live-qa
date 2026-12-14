import type { Cancel, Scheduler } from '../../src/link/scheduler';

interface Task {
  id: number;
  delayMs: number;
  run: () => void;
}

/**
 * A scheduler the test drives by hand: nothing runs until the test calls
 * `runNext()`. Tests wait for a task to be scheduled with `whenScheduled()`
 * (a condition), never for time to pass.
 */
export class FakeScheduler implements Scheduler {
  private tasks: Task[] = [];
  private nextId = 0;
  private waiters: (() => void)[] = [];
  /** Every delay ever requested, in order (to check backoff). */
  readonly history: number[] = [];

  schedule(delayMs: number, run: () => void): Cancel {
    const task = { id: ++this.nextId, delayMs, run };
    this.tasks.push(task);
    this.history.push(delayMs);
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
    return () => {
      this.tasks = this.tasks.filter((t) => t.id !== task.id);
    };
  }

  get pending(): number {
    return this.tasks.length;
  }

  /** Delays of the tasks waiting to run. */
  get delays(): number[] {
    return this.tasks.map((t) => t.delayMs);
  }

  whenScheduled(): Promise<void> {
    if (this.tasks.length > 0) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Runs the oldest pending task. */
  runNext(): void {
    const task = this.tasks.shift();
    if (!task) throw new Error('FakeScheduler: nothing scheduled');
    task.run();
  }
}
