/**
 * Device clock skew for a real browser page (phase 6B, R-05).
 *
 * A device whose wall clock is off by `offsetMs` reports every wall-clock
 * reading that much off: `Date.now()`, `new Date()`, `Date()` and
 * `performance.timeOrigin` (the wall time the page's monotonic clock counts
 * from). The monotonic clock itself, `performance.now()` (ms since the page
 * started), does not move with the wall clock, so it is left alone: that is
 * the point of a monotonic clock, and the recorder's timestamps rely on it.
 *
 * `installClockSkew` is passed to `page.evaluateOnNewDocument`, so it runs in
 * every document before any of the page's own scripts. It must stay
 * self-contained (no imports, no closures over module scope). It records what
 * it did in `window.__clockSkew`, which the probe (CH-100) reads to prove the
 * patch ran first and that the app's world sees the skewed time.
 */
import type { Page } from 'puppeteer';

export interface ClockSkewProbe {
  offsetMs: number;
  /** document.readyState when the patch ran: 'loading' means before the page's scripts. */
  readyState: string;
  /** <script> elements in the document when the patch ran: 0 means none had run. */
  scriptsBefore: number;
}

/**
 * Replaces the global Date (constructor, Date.now, Date() as a function) and
 * performance.timeOrigin with readings `offsetMs` off. Dates built from a
 * value (`new Date(0)`, `Date.parse`, `Date.UTC`) are unchanged: only "now" is
 * skewed. Idempotent: a second install in the same document does nothing.
 */
export function installClockSkew(offsetMs: number, target: typeof globalThis = globalThis): void {
  const scope = target as typeof globalThis & {
    __clockSkew?: ClockSkewProbe;
    document?: Document;
  };
  if (scope.__clockSkew) return;
  const RealDate = scope.Date;
  const skewedNow = () => RealDate.now() + offsetMs;

  function SkewedDate(this: unknown, ...args: unknown[]): Date | string {
    if (!new.target) return new RealDate(skewedNow()).toString();
    return args.length === 0
      ? new RealDate(skewedNow())
      : new (RealDate as unknown as new (...a: unknown[]) => Date)(...args);
  }
  SkewedDate.prototype = RealDate.prototype;
  SkewedDate.now = skewedNow;
  SkewedDate.parse = RealDate.parse;
  SkewedDate.UTC = RealDate.UTC;
  scope.Date = SkewedDate as unknown as DateConstructor;

  const performance = scope.performance as Performance | undefined;
  if (performance) {
    const origin = performance.timeOrigin + offsetMs;
    Object.defineProperty(performance, 'timeOrigin', { get: () => origin, configurable: true });
  }

  scope.__clockSkew = {
    offsetMs,
    readyState: scope.document?.readyState ?? 'no-document',
    scriptsBefore: scope.document ? scope.document.scripts.length : 0,
  };
}

/** Installs the skew in every document the page loads from now on (call before goto). */
export async function skewPageClock(page: Page, offsetMs: number): Promise<void> {
  await page.evaluateOnNewDocument(installClockSkew, offsetMs);
}

export interface PageClockReading {
  /** Node's Date.now() just before and just after the page read its clock. */
  nodeBefore: number;
  nodeAfter: number;
  dateNow: number;
  newDate: number;
  dateString: string;
  timeOriginPlusNow: number;
  probe: ClockSkewProbe | null;
}

/** Reads the page's wall clock every way an app can, bracketed by Node's clock. */
export async function readPageClock(page: Page): Promise<PageClockReading> {
  const nodeBefore = Date.now();
  const inPage = await page.evaluate(() => ({
    dateNow: Date.now(),
    newDate: new Date().getTime(),
    dateString: Date(),
    timeOriginPlusNow: performance.timeOrigin + performance.now(),
    probe: (window as unknown as { __clockSkew?: ClockSkewProbe }).__clockSkew ?? null,
  }));
  return { nodeBefore, nodeAfter: Date.now(), ...inPage };
}

/**
 * The skew a reading shows, if every source agrees: each page reading minus
 * Node's clock lies within [offset - slack, offset + slack]. Returns the
 * measured offsets, or throws naming the source that disagrees.
 */
export function measuredSkew(
  reading: PageClockReading,
  expectedMs: number,
  slackMs: number,
): Record<string, number> {
  const parsedString = Date.parse(reading.dateString);
  const sources: Record<string, number> = {
    dateNow: reading.dateNow,
    newDate: reading.newDate,
    // Date() has whole seconds: allow one more second.
    dateString: parsedString,
    timeOriginPlusNow: reading.timeOriginPlusNow,
  };
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(sources)) {
    const extra = name === 'dateString' ? 1000 : 0;
    const low = reading.nodeBefore + expectedMs - slackMs - extra;
    const high = reading.nodeAfter + expectedMs + slackMs;
    if (!(value >= low && value <= high)) {
      throw new Error(
        `${name} reads ${value}, outside [${low}, ${high}] for a skew of ${expectedMs} ms`,
      );
    }
    out[name] = Math.round(value - (reading.nodeBefore + reading.nodeAfter) / 2);
  }
  return out;
}
