/**
 * Server (virtual) time as the client sees it (risk R-05). The device's wall
 * clock is never read: a TV whose clock is minutes off still counts a poll
 * down correctly.
 *
 * - `sync(virtualMs, mode)`: an authoritative sample (a snapshot, GET /time).
 *   It may go backwards: a new run starts again at 0.
 * - `observe(virtualMs)`: an event's time; it only moves the clock forward.
 * - `now()`: in realtime mode, the last sample plus the monotonic time elapsed
 *   since; in manual mode (tests drive time with the control API) the last
 *   sample, frozen.
 */
export type ClockMode = 'manual' | 'realtime';

export class ServerClock {
  private baseMs: number | null = null;
  private baseMonotonic = 0;
  private currentMode: ClockMode = 'manual';

  /** `monotonic` is a clock that never jumps, such as `performance.now`. */
  constructor(private readonly monotonic: () => number) {}

  get mode(): ClockMode {
    return this.currentMode;
  }

  sync(virtualMs: number, mode?: ClockMode): void {
    if (mode) this.currentMode = mode;
    this.baseMs = virtualMs;
    this.baseMonotonic = this.monotonic();
  }

  observe(virtualMs: number): void {
    const now = this.now();
    if (now === null || virtualMs > now) this.sync(virtualMs);
  }

  now(): number | null {
    if (this.baseMs === null) return null;
    if (this.currentMode === 'manual') return this.baseMs;
    return this.baseMs + Math.max(0, this.monotonic() - this.baseMonotonic);
  }
}

/** Time left until `closesAtMs` by the server clock, never below 0; null if either is unknown. */
export function timeLeftMs(closesAtMs: number | null, serverNowMs: number | null): number | null {
  if (closesAtMs === null || serverNowMs === null) return null;
  return Math.max(0, closesAtMs - serverNowMs);
}

/** `M:SS`, whole seconds rounded up (so 0:00 shows only when the time is really up). */
export function formatCountdown(ms: number | null): string {
  if (ms === null) return '--:--';
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
