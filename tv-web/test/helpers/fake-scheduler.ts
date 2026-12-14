import type { Cancel, Scheduler } from '../../src/logic/scheduler';

interface Task {
  id: number;
  dueMs: number;
  delayMs: number;
  run: () => void;
}

/**
 * A scheduler on a virtual clock the test moves by hand. Nothing runs until
 * the test calls `advance(ms)` (timers) or `flushFrames()` (animation frames),
 * so tests never wait on real time (CLAUDE.md rule 4).
 */
export class FakeScheduler implements Scheduler {
  private tasks: Task[] = [];
  private frames: Task[] = [];
  private nextId = 0;
  private nowMs = 0;
  /** Every timer delay ever requested, in order (to check backoff). */
  readonly history: number[] = [];

  schedule(delayMs: number, run: () => void): Cancel {
    const task = { id: ++this.nextId, dueMs: this.nowMs + delayMs, delayMs, run };
    this.tasks.push(task);
    this.history.push(delayMs);
    return () => {
      this.tasks = this.tasks.filter((t) => t.id !== task.id);
    };
  }

  frame(run: () => void): Cancel {
    const task = { id: ++this.nextId, dueMs: this.nowMs, delayMs: 0, run };
    this.frames.push(task);
    return () => {
      this.frames = this.frames.filter((t) => t.id !== task.id);
    };
  }

  /** Virtual time in ms since the scheduler was made. */
  get now(): number {
    return this.nowMs;
  }

  /** Timers waiting to run. */
  get pending(): number {
    return this.tasks.length;
  }

  /** Delays of the timers waiting to run, oldest first. */
  get delays(): number[] {
    return this.tasks.map((t) => t.delayMs);
  }

  get pendingFrames(): number {
    return this.frames.length;
  }

  /** Runs every animation frame callback requested so far (one "paint"). */
  flushFrames(): number {
    const due = this.frames;
    this.frames = [];
    for (const task of due) task.run();
    return due.length;
  }

  /** Moves virtual time forward, running every timer that falls due, in due order. */
  advance(ms: number): void {
    const target = this.nowMs + ms;
    for (;;) {
      const next = [...this.tasks]
        .sort((a, b) => a.dueMs - b.dueMs || a.id - b.id)
        .find((t) => t.dueMs <= target);
      if (!next) break;
      this.tasks = this.tasks.filter((t) => t.id !== next.id);
      this.nowMs = Math.max(this.nowMs, next.dueMs);
      next.run();
    }
    this.nowMs = target;
  }

  /** Runs only timers already due (delay 0). */
  runDue(): void {
    this.advance(0);
  }
}
