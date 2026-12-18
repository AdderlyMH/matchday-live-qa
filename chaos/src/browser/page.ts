/**
 * Reading what a member sees, at a known server time. tv-web shows server
 * (virtual) time: from snapshots, event times and a GET /time sample once a
 * second (tv-web/src/app/app-store.ts). With live-sim's manual clock, "what
 * the screen shows at virtual time t" is: after the page received a /time
 * answer with virtual_ms = t (and the events up to t), two animation frames
 * later. Every wait here is that kind of condition, bounded by WAIT_MS.
 */
import { nextFrame, textOf, WAIT_MS } from '@matchday/tv-web-e2e';
import type { Session } from '@matchday/tv-web-e2e';
import type { HTTPResponse, Page } from 'puppeteer';

/** Resolves once the page has received a live-sim GET /time answer at `virtualMs`. */
export async function waitForServerTime(page: Page, virtualMs: number): Promise<void> {
  await page.waitForResponse(
    async (response: HTTPResponse) => {
      if (!response.url().endsWith('/live-sim/time') || !response.ok()) return false;
      try {
        return ((await response.json()) as { virtual_ms?: number }).virtual_ms === virtualMs;
      } catch {
        return false;
      }
    },
    { timeout: WAIT_MS },
  );
}

/**
 * Advances live-sim to `atMs`, then waits until the page has every emitted
 * event and a /time sample at `atMs`, and two frames have been painted.
 */
export async function advanceAndSettle(session: Session, atMs: number): Promise<number> {
  const timeSeen = waitForServerTime(session.page, atMs);
  const emitted = await session.advanceTo(atMs);
  const last = emitted.at(-1);
  if (last) await session.waitForFrames(`"id":"${last.id}"`);
  await timeSeen;
  await nextFrame(session.page);
  await nextFrame(session.page);
  return emitted.length;
}

/** What a member sees: the values the shared element ids show. */
export interface Screen {
  period: string | null;
  clock: string | null;
  score: string;
  player: string | null;
  ad: boolean;
  poll: boolean;
  countdown: string | null;
  results: boolean;
  options: string[];
}

export async function readScreen(page: Page): Promise<Screen> {
  const [period, clock, home, away, player] = await Promise.all([
    textOf(page, 'match-period'),
    textOf(page, 'match-clock'),
    textOf(page, 'score-home'),
    textOf(page, 'score-away'),
    textOf(page, 'player-state'),
  ]);
  const rest = await page.evaluate(() => {
    const has = (id: string) => document.querySelector(`[data-testid="${id}"]`) !== null;
    return {
      ad: has('ad-overlay'),
      poll: has('poll-panel'),
      countdown: document.querySelector('[data-testid="poll-countdown"]')?.textContent ?? null,
      results: has('poll-results-label'),
      options: Array.from(document.querySelectorAll('[data-testid^="poll-option--"]')).map(
        (el) => el.getAttribute('data-testid') ?? '',
      ),
    };
  });
  return { period, clock, score: `${home ?? '?'}-${away ?? '?'}`, player, ...rest };
}

/** Live-sim WebSockets the page opened and closed (CDP), to see a cut and a resume. */
export interface SocketLog {
  opened: string[];
  closed: number;
  /** Resolves once `count` live-sim sockets have been opened in total. */
  waitForOpened(count: number): Promise<void>;
  /** Resolves once `count` live-sim sockets have been closed in total. */
  waitForClosed(count: number): Promise<void>;
}

export async function watchLiveSockets(page: Page): Promise<SocketLog> {
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');
  const ids = new Set<string>();
  const waiters = new Set<() => void>();
  const log: SocketLog = {
    opened: [],
    closed: 0,
    waitForOpened: (count) =>
      until(() => log.opened.length >= count, `${count} live sockets opened`),
    waitForClosed: (count) => until(() => log.closed >= count, `${count} live sockets closed`),
  };
  const notify = () => {
    for (const check of [...waiters]) check();
  };
  function until(done: () => boolean, what: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const signal = AbortSignal.timeout(WAIT_MS);
      const check = () => {
        if (!done()) return;
        waiters.delete(check);
        resolve();
      };
      signal.addEventListener('abort', () => {
        waiters.delete(check);
        reject(new Error(`timed out after ${WAIT_MS} ms waiting for ${what}`));
      });
      waiters.add(check);
      check();
    });
  }
  cdp.on('Network.webSocketCreated', (event) => {
    if (!event.url.includes('/live-sim/live')) return;
    ids.add(event.requestId);
    log.opened.push(event.url);
    notify();
  });
  cdp.on('Network.webSocketClosed', (event) => {
    if (!ids.has(event.requestId)) return;
    log.closed += 1;
    notify();
  });
  return log;
}

/** Each time the poll panel went from absent to present, in the recorder's states. */
export function appearances(states: readonly { poll: boolean }[]): number {
  let count = 0;
  let before = false;
  for (const state of states) {
    if (state.poll && !before) count += 1;
    before = state.poll;
  }
  return count;
}

/** Each time focus moved onto `id`, in the recorder's states. */
export function focusMovesTo(states: readonly { focus: string | null }[], id: string): number {
  let count = 0;
  let before: string | null = null;
  for (const state of states) {
    if (state.focus === id && before !== id) count += 1;
    before = state.focus;
  }
  return count;
}
