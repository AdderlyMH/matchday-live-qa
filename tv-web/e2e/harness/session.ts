/**
 * One member's session against the shared stack, and the test wrapper.
 *
 * startSession loads the live-sim scenario (a new run), waits until
 * vote-service follows it, opens a fresh isolated browser context at
 * 1920x1080 with the recorder installed before the page loads, opens tv-web
 * for the member and waits until app-root is present, connection-banner
 * absent (both sockets connected) and the first snapshot on screen
 * (match-period shows a period). "Connected" alone is not enough: tv-web
 * hides the banner when the snapshot message arrives, and paints the
 * snapshot at the next animation frame.
 *
 * e2eTest wraps a test body: after it, every page must have no recorder
 * violations; on any failure the artifacts are written, then the error is
 * rethrown. Browser contexts are always closed.
 *
 * openSession, newOwned and closeOwned are also the entry point the chaos
 * experiments use (index.ts): they pass their own SessionEnv (a preview behind
 * Toxiproxy, no network switch) instead of the one global setup writes.
 */
import puppeteer from 'puppeteer';
import type { Browser, BrowserContext, Page } from 'puppeteer';
import { dumpArtifacts } from './artifacts';
import { recorderLog, waitForGone, waitForTestId } from './dom';
import { readHarnessEnv, WAIT_MS } from './env';
import type { HarnessEnv } from './env';
import { netSwitch } from '@matchday/net-switch';
import type { NetSwitch } from '@matchday/net-switch';
import { noNetSwitch } from './net-stub';
import { formatViolations, installRecorder } from './recorder';
import { StackClient, VirtualTimeline } from './stack-client';
import type { Arrival, LiveEvent } from './stack-client';

/** The match-period texts element-ids.md defines: shown once a snapshot is on screen. */
const PERIOD_LABELS = ['Pre-match', 'First half', 'Half time', 'Second half', 'Full time'];

export interface SessionOptions {
  /** live-sim scenario file name, with or without .yaml. */
  scenario: string;
  member?: string;
  /** Arrival order for every advance of this session (default as_emitted). */
  arrival?: Arrival;
  /** Advance live-sim to this virtual time BEFORE the app opens (a member who joins late). */
  startAt?: number;
  /**
   * Runs once the page exists and before tv-web is loaded, so anything it
   * installs with page.evaluateOnNewDocument runs before the app's first
   * script (the chaos experiments patch the device clock here).
   */
  beforeLoad?: (page: Page) => Promise<void>;
}

/**
 * Where a session runs. The e2e suite's global setup provides all of it; a
 * caller without tools/net-switch leaves netControlUrl out, and session.net
 * then throws when used.
 */
export type SessionEnv = Omit<HarnessEnv, 'netControlUrl'> & { netControlUrl?: string };

/** What a test opened, so it can be checked and closed afterwards. */
export interface Owned {
  browser: Browser | null;
  contexts: BrowserContext[];
  sessions: Session[];
}

export function newOwned(): Owned {
  return { browser: null, contexts: [], sessions: [] };
}

/** Closes every browser context a test opened and disconnects (never closes) the shared browser. */
export async function closeOwned(owned: Owned): Promise<void> {
  for (const context of owned.contexts) await context.close().catch(() => undefined);
  await owned.browser?.disconnect().catch(() => undefined);
}

export interface Session {
  page: Page;
  stack: StackClient;
  net: NetSwitch;
  run: number;
  member: string;
  timeline: VirtualTimeline;
  /** Browser console lines (all levels, network errors included). */
  consoleLines: string[];
  /** URLs of every WebSocket the page opened, in order (CDP Network.webSocketCreated). */
  webSocketUrls: string[];
  /** Payload of every WebSocket frame the page received, in order (CDP Network.webSocketFrameReceived). */
  framesReceived: string[];
  /**
   * Resolves once the page has received `count` WebSocket frames whose payload
   * contains `text` (counting frames already received). A condition: it lets a
   * test know a message reached the client before checking that nothing changed.
   */
  waitForFrames(text: string, count?: number): Promise<void>;
  /**
   * Advances live-sim to virtual time `atMs` (absolute, as in the scenario
   * step) and waits until vote-service has applied what was emitted.
   */
  advanceTo(atMs: number): Promise<LiveEvent[]>;
  /** Changes a flag (live-sim emits flag_change now) and waits until vote-service applied it. */
  setFlag(name: string, enabled: boolean): Promise<LiveEvent>;
}

export interface TestContext {
  startSession(options: SessionOptions): Promise<Session>;
}

/**
 * Opens one member's session (see the file comment). `env` defaults to what
 * the e2e suite's global setup wrote.
 */
export async function openSession(
  options: SessionOptions,
  owned: Owned,
  env: SessionEnv = readHarnessEnv(),
): Promise<Session> {
  const stack = new StackClient(env.liveSimUrl, env.voteUrl);
  const member = options.member ?? 'member-a';
  const arrival = options.arrival ?? 'as_emitted';
  const timeline = new VirtualTimeline();

  const run = await stack.load(options.scenario);
  await stack.waitForSeq(0, run);

  const advanceTo = async (atMs: number) => {
    const { emitted, virtual_ms } = await stack.advance(timeline.deltaTo(atMs), arrival);
    if (virtual_ms !== atMs)
      throw new Error(`live-sim is at ${virtual_ms} ms, expected ${atMs} ms`);
    const last = emitted.at(-1);
    if (last) await stack.waitForSeq(last.seq, run);
    return emitted;
  };
  if (options.startAt !== undefined) await advanceTo(options.startAt);

  owned.browser ??= await puppeteer.connect({
    browserWSEndpoint: env.browserWSEndpoint,
    defaultViewport: null,
  });
  const context = await owned.browser.createBrowserContext();
  owned.contexts.push(context);
  const page = await context.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  const consoleLines: string[] = [];
  page.on('console', (message) => consoleLines.push(`[${message.type()}] ${message.text()}`));
  page.on('pageerror', (error) => consoleLines.push(`[pageerror] ${(error as Error).message}`));
  const webSocketUrls: string[] = [];
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');
  cdp.on('Network.webSocketCreated', (event) => webSocketUrls.push(event.url));
  const framesReceived: string[] = [];
  const frameWaiters = new Set<() => void>();
  cdp.on('Network.webSocketFrameReceived', (event) => {
    framesReceived.push(event.response.payloadData);
    for (const check of [...frameWaiters]) check();
  });
  const waitForFrames = (text: string, count = 1) =>
    new Promise<void>((resolve, reject) => {
      const signal = AbortSignal.timeout(WAIT_MS);
      const check = () => {
        if (framesReceived.filter((f) => f.includes(text)).length < count) return;
        frameWaiters.delete(check);
        resolve();
      };
      signal.addEventListener('abort', () => {
        frameWaiters.delete(check);
        reject(new Error(`no ${count} WebSocket frame(s) containing ${text} within ${WAIT_MS} ms`));
      });
      frameWaiters.add(check);
      check();
    });
  await options.beforeLoad?.(page);
  await page.evaluateOnNewDocument(installRecorder);

  const session: Session = {
    page,
    stack,
    net: env.netControlUrl === undefined ? noNetSwitch() : netSwitch(env.netControlUrl),
    run,
    member,
    timeline,
    consoleLines,
    webSocketUrls,
    framesReceived,
    waitForFrames,
    advanceTo,
    async setFlag(name, enabled) {
      const event = await stack.setFlag(name, enabled);
      await stack.waitForSeq(event.seq, run);
      return event;
    },
  };
  owned.sessions.push(session);

  await page.goto(`${env.previewUrl}/?member=${encodeURIComponent(member)}`, {
    waitUntil: 'load',
    timeout: WAIT_MS,
  });
  await waitForTestId(page, 'app-root');
  await waitForGone(page, 'connection-banner');
  await page.waitForFunction(
    (labels) =>
      labels.includes(document.querySelector('[data-testid="match-period"]')?.textContent ?? ''),
    { timeout: WAIT_MS },
    PERIOD_LABELS,
  );
  return session;
}

/** Fails with the recorder's violations (I1-I4), if any. */
export async function expectNoInvariantViolations(page: Page): Promise<void> {
  const log = await recorderLog(page);
  if (log.violations.length > 0) {
    throw new Error(`recorder invariant violations:\n${formatViolations(log.violations)}`);
  }
}

/** A scenario test: `title` must start with the scenario id and a colon (FORMAT.md). */
export function e2eTest(title: string, body: (t: TestContext) => Promise<void>): void {
  test(title, async () => {
    const owned = newOwned();
    try {
      await body({ startSession: (options) => openSession(options, owned) });
      for (const session of owned.sessions) await expectNoInvariantViolations(session.page);
    } catch (error) {
      const dir = await dumpArtifacts(
        title,
        error,
        owned.sessions.map((s) => ({
          page: s.page,
          consoleLines: s.consoleLines,
          controlCalls: s.stack.calls(),
        })),
      ).catch((e: unknown) => `artifacts failed: ${String(e)}`);
      if (error instanceof Error) error.message = `${error.message}\n\nFailure artifacts: ${dir}`;
      throw error;
    } finally {
      await closeOwned(owned);
    }
  });
}
