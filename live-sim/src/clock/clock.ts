/**
 * The virtual clock. Virtual time starts at 0 (scenario t+0) and only moves
 * forward. The engine reads it to decide which timeline events are due; event
 * timestamps always come from the scenario, never from the clock, so replays
 * are deterministic.
 */
export interface Clock {
  readonly mode: ClockMode;
  /** Current virtual time in ms. */
  now(): number;
  isRunning(): boolean;
  start(): void;
  pause(): void;
  /** Moves virtual time forward by `ms` at once (a seek), in either mode. */
  advance(ms: number): void;
  /** Back to virtual time 0, paused. */
  reset(): void;
}

/** Every clock mode; `GET /time` reports the current one. */
export const CLOCK_MODES = ['manual', 'realtime'] as const;
export type ClockMode = (typeof CLOCK_MODES)[number];

/** A wall-clock source in ms. Injected so realtime mode can be tested without waiting. */
export type TimeSource = () => number;

function assertAdvance(ms: number): void {
  if (!Number.isInteger(ms) || ms < 0) {
    throw new RangeError(`advance needs a whole number of ms >= 0, got ${ms}`);
  }
}

/**
 * Manual mode (the default, used by tests): time moves only when `advance` is
 * called. `start`/`pause` only record whether the show is "running".
 */
export class ManualClock implements Clock {
  readonly mode = 'manual' as const;
  private virtualMs = 0;
  private running = false;

  now(): number {
    return this.virtualMs;
  }

  isRunning(): boolean {
    return this.running;
  }

  start(): void {
    this.running = true;
  }

  pause(): void {
    this.running = false;
  }

  advance(ms: number): void {
    assertAdvance(ms);
    this.virtualMs += ms;
  }

  reset(): void {
    this.virtualMs = 0;
    this.running = false;
  }
}

/**
 * Realtime mode (demos): while running, virtual time follows the wall clock
 * multiplied by `rate`. `advance` still seeks forward instantly.
 */
export class RealtimeClock implements Clock {
  readonly mode = 'realtime' as const;
  private baseMs = 0;
  private wallAnchor: number | null = null;

  constructor(
    private readonly source: TimeSource,
    readonly rate = 1,
  ) {
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new RangeError(`rate must be a number > 0, got ${rate}`);
    }
  }

  now(): number {
    if (this.wallAnchor === null) return this.baseMs;
    const elapsedWall = Math.max(0, this.source() - this.wallAnchor);
    return this.baseMs + Math.floor(elapsedWall * this.rate);
  }

  isRunning(): boolean {
    return this.wallAnchor !== null;
  }

  start(): void {
    if (this.wallAnchor === null) this.wallAnchor = this.source();
  }

  pause(): void {
    if (this.wallAnchor === null) return;
    this.baseMs = this.now();
    this.wallAnchor = null;
  }

  advance(ms: number): void {
    assertAdvance(ms);
    this.baseMs += ms;
  }

  reset(): void {
    this.baseMs = 0;
    this.wallAnchor = null;
  }
}
