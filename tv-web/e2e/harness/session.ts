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
import { ParityTracer, parityRunFromTitle } from './parity';
import type { ParityRun } from './parity';
import { OVERLAY_FLAG, OVERLAY_SUFFIX, overlayVersions, parityFlagsOf } from './parity-rules';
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
  /**
   * The player overlay the run starts with (phase 7, R-07). 'v2' loads the
   * scenario with overlay.v2 on (live-sim POST /control/load with flags: no
   * flag_change, so every seq stays the same); absent or 'v1': the scenario's
   * own value (off in every scenario file).
   */
  overlay?: 'v1' | 'v2';
  /** Record a parity trace of this session (parity.ts); e2eTest sets it. */
  parity?: ParityRun;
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
  /** The parity trace of this session, when one is recorded (SessionOptions.parity). */
  parity: ParityTracer | null;
}

export interface TestContext {
  startSession(options: SessionOptions): Promise<Session>;
  /** The overlay version this run started with (v1 unless it is an [overlay.v2] run). */
  overlay: 'v1' | 'v2';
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

  const run = await stack.load(
    options.scenario,
    options.overlay === 'v2' ? { [OVERLAY_FLAG]: true } : undefined,
  );
  await stack.waitForSeq(0, run);

  let tracer: ParityTracer | null = null;
  let lastSeq = 0;
  const advanceTo = async (atMs: number) => {
    await tracer?.boundary(`advance t+${atMs}ms`);
    const { emitted, virtual_ms } = await stack.advance(timeline.deltaTo(atMs), arrival);
    if (virtual_ms !== atMs)
      throw new Error(`live-sim is at ${virtual_ms} ms, expected ${atMs} ms`);
    const last = emitted.at(-1);
    if (last) {
      lastSeq = last.seq;
      tracer?.expectSeq(last.seq);
      await stack.waitForSeq(last.seq, run);
    }
    tracer?.relabel(
      `advance t+${atMs}ms${emitted.length > 0 ? `: ${emitted.map((e) => e.type).join(', ')}` : ''}`,
    );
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
  if (options.parity) {
    tracer = new ParityTracer(options.parity, page, cdp, stack, run, () => timeline.now);
    tracer.expectSeq(lastSeq);
  }
  const net = env.netControlUrl === undefined ? noNetSwitch() : netSwitch(env.netControlUrl);

  const session: Session = {
    page,
    stack,
    net: tracer === null ? net : tracedNet(net, tracer),
    run,
    member,
    timeline,
    consoleLines,
    webSocketUrls,
    framesReceived,
    waitForFrames,
    advanceTo,
    async setFlag(name, enabled) {
      await tracer?.boundary(`flag ${name}=${String(enabled)}`);
      const event = await stack.setFlag(name, enabled);
      tracer?.expectSeq(event.seq);
      await stack.waitForSeq(event.seq, run);
      return event;
    },
    parity: tracer,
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

/** The network switch, with each switch closing the parity trace's step first. */
function tracedNet(net: NetSwitch, tracer: ParityTracer): NetSwitch {
  return {
    async down() {
      await tracer.boundary('net down');
      tracer.setNetwork(false);
      return net.down();
    },
    async up() {
      await tracer.boundary('net up');
      tracer.setNetwork(true);
      return net.up();
    },
    state: () => net.state(),
  };
}

/** Fails with the recorder's violations (I1-I4), if any. */
export async function expectNoInvariantViolations(page: Page): Promise<void> {
  const log = await recorderLog(page);
  if (log.violations.length > 0) {
    throw new Error(`recorder invariant violations:\n${formatViolations(log.violations)}`);
  }
}

export interface E2eTestOptions {
  /**
   * Record a parity trace of the first session even though the scenario has
   * no parity run (PARITY-001 compares its own steps). Written as
   * <scenario>.trace.json, which the comparer does not pair.
   */
  trace?: boolean;
}

/**
 * A scenario test: `title` must start with the scenario id and a colon
 * (FORMAT.md). If the scenario lists overlay.v2 in parity_flags
 * (test-plan/scenarios/<id>.yaml), the same body is registered twice: `title`
 * with overlay v1 and `title [overlay.v2]` with overlay v2 on from the
 * start, each recording a parity trace (reports/parity/tv-web) that
 * npm run parity compares. The scenario file stays the only source of truth.
 */
export function e2eTest(
  title: string,
  body: (t: TestContext) => Promise<void>,
  options: E2eTestOptions = {},
): void {
  const id = /^([A-Z]{2,6}-\d{3}):/.exec(title)?.[1];
  if (!id) throw new Error(`e2eTest: "${title}" must start with a scenario id and a colon`);
  const parity = parityFlagsOf(id).includes(OVERLAY_FLAG);
  if (!parity) {
    registerTest(title, body, 'v1', options.trace ? { file: `${id}.trace.json` } : null);
    return;
  }
  for (const overlay of overlayVersions()) {
    const name = overlay === 'v1' ? title : `${title}${OVERLAY_SUFFIX}`;
    registerTest(name, body, overlay, {});
  }
}

function registerTest(
  title: string,
  body: (t: TestContext) => Promise<void>,
  overlay: 'v1' | 'v2',
  trace: { file?: string } | null,
): void {
  test(title, async () => {
    const owned = newOwned();
    let traced: Session | null = null;
    const startSession = async (options: SessionOptions) => {
      const first = trace !== null && traced === null;
      const session = await openSession(
        { ...options, overlay, ...(first ? { parity: parityRunFromTitle(title, overlay) } : {}) },
        owned,
      );
      if (first) traced = session;
      return session;
    };
    let failed = false;
    try {
      await body({ startSession, overlay });
      await (traced as Session | null)?.parity?.finish();
      for (const session of owned.sessions) await expectNoInvariantViolations(session.page);
    } catch (error) {
      failed = true;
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
      const tracer = (traced as Session | null)?.parity;
      if (tracer) {
        // After a failure the trace is written as far as it got (no waiting), for the artifacts.
        if (failed) await tracer.finish(false).catch(() => undefined);
        tracer.write(undefined, trace?.file);
      }
      await closeOwned(owned);
    }
  });
}
