/**
 * The parity trace (phase 7, R-07): one entry per scenario step of one e2e
 * run, written to reports/parity/tv-web/<scenario>[-<variant>].<v1|v2>.json
 * and compared by test-plan/parity (npm run parity). Format:
 * test-plan/parity/README.md.
 *
 * A step is what the test did between two member or control actions: the
 * launch, an advance of live-sim's clock, a flag change, the network going
 * down or up, a key press. Before the next action starts (and at the end of
 * the test) the step is closed: the tracer waits until the page has settled
 * on what the services say (below), then records the DOM contract through
 * shared ids (dom-contract.ts), the recorder's focus changes, announcements
 * and invariant violations since the step began (recorder.ts), and every
 * request and WebSocket the page opened during the step (trace-requests.ts).
 *
 * Settled means, while the member's network is up: the page received
 * live-sim's latest seq; its last GET /time answer is the current virtual
 * time (so the countdown and the match clock are final); it received
 * vote-service's latest tally version of every poll it knows; then two
 * painted frames. Each is a condition on what the page received (CDP
 * events), bounded by WAIT_MS; there is no timer. While the network is
 * down there is nothing to wait for, and such a step's requests and sockets
 * are kept once each: how many reconnect attempts a backoff makes while
 * cut off depends on wall time, not on the overlay.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CDPSession, HTTPResponse, Page } from 'puppeteer';
import { traceFileName, TRACE_FORMAT } from '@matchday/parity';
import type { Trace, TraceConnection, TraceRequest, TraceStep } from '@matchday/parity';
import { onBeforeAction } from './actions';
import { CONTRACT_ATTRIBUTES, captureContract } from './dom-contract';
import { nextFrame, recorderLog } from './dom';
import { WAIT_MS } from './env';
import { PARITY_REPORTS_DIR, sharedIds } from './parity-rules';
import { RECORDER_START, sliceRecorderLog } from './recorder';
import type { RecorderCursor } from './recorder';
import type { StackClient } from './stack-client';
import { RequestTracer, sortRequests } from './trace-requests';

export interface ParityRun {
  /** Scenario id (VOTE-003), arrival variant (a/b or null), overlay version, the test's name. */
  scenario: string;
  variant: string | null;
  overlay: 'v1' | 'v2';
  test: string;
}

interface OpenStep {
  label: string;
  /** The network was down at some point of the step. */
  degraded: boolean;
  requests: TraceRequest[];
  connections: TraceConnection[];
}

/** The scenario id and arrival variant a test name carries (FORMAT.md). */
export function parityRunFromTitle(title: string, overlay: 'v1' | 'v2'): ParityRun {
  const id = /^([A-Z]{2,6}-\d{3}):/.exec(title)?.[1];
  if (!id) throw new Error(`"${title}" does not start with a scenario id and a colon`);
  const variant = / \[(a|b)\](?: \[[a-z0-9_.]+\])?$/.exec(title)?.[1] ?? null;
  return { scenario: id, variant, overlay, test: title };
}

function uniqueSorted<T>(items: T[]): T[] {
  const seen = new Map<string, T>();
  for (const item of items) seen.set(JSON.stringify(item), item);
  return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
}

export class ParityTracer {
  readonly steps: TraceStep[] = [];
  private current: OpenStep;
  private cursor: RecorderCursor = RECORDER_START;
  private readonly requestTracer = new RequestTracer();
  private readonly waiters = new Set<() => void>();
  private readonly socketUrls = new Map<string, string>();
  private netUp = true;
  private expectedSeq = 0;
  private liveSeqSeen = 0;
  private lastTimeMs: number | null = null;
  private readonly tallyVersionSeen = new Map<string, number>();
  private readonly pollIds = new Set<string>();
  private finished = false;

  constructor(
    readonly run: ParityRun,
    private readonly page: Page,
    cdp: CDPSession,
    private readonly stack: StackClient,
    private readonly liveRun: number,
    private readonly virtualNow: () => number,
  ) {
    this.current = { label: 'launch', degraded: false, requests: [], connections: [] };
    cdp.on('Network.requestWillBeSent', (event) => {
      const request = this.requestTracer.request({
        method: event.request.method,
        url: event.request.url,
        headers: event.request.headers,
        body: event.request.postData ?? null,
      });
      if (request) this.current.requests.push(request);
    });
    cdp.on('Network.webSocketCreated', (event) => {
      this.socketUrls.set(event.requestId, event.url);
      const connection = this.requestTracer.connection(event.url, this.liveRun);
      if (connection) this.current.connections.push(connection);
    });
    cdp.on('Network.webSocketFrameReceived', (event) => {
      this.onFrame(this.socketUrls.get(event.requestId) ?? '', event.response.payloadData);
      this.notify();
    });
    page.on('response', (response) => {
      void this.onResponse(response);
    });
    onBeforeAction(page, (label) => this.boundary(label));
  }

  /** live-sim emitted up to `seq`: the step is not settled before the page has it. */
  expectSeq(seq: number): void {
    this.expectedSeq = Math.max(this.expectedSeq, seq);
  }

  /** Closes the current step and opens one for the action about to happen. */
  async boundary(label: string): Promise<void> {
    if (this.finished) return;
    await this.close();
    this.current = { label, degraded: !this.netUp, requests: [], connections: [] };
  }

  /** Renames the open step (an advance knows what it emitted only afterwards). */
  relabel(label: string): void {
    this.current.label = label;
  }

  /** The member's network went down or came back (the network switch). */
  setNetwork(up: boolean): void {
    this.netUp = up;
    // Reconnect attempts straddle the switch: the step that brings the network back is degraded too.
    this.current.degraded = true;
  }

  /** Closes the last step. `settle` false after a failure: record what is there, wait for nothing. */
  async finish(settle = true): Promise<Trace> {
    if (!this.finished) {
      await this.close(settle);
      this.finished = true;
      onBeforeAction(this.page, null);
    }
    return this.trace();
  }

  trace(): Trace {
    return { format: TRACE_FORMAT, platform: 'tv-web', ...this.run, steps: this.steps };
  }

  /** Writes the trace to reports/parity/tv-web (by default as <key>.<overlay>.json); returns the file. */
  write(dir = PARITY_REPORTS_DIR, name = traceFileName(this.run)): string {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    writeFileSync(file, `${JSON.stringify(this.trace(), null, 2)}\n`);
    return file;
  }

  // ---------------------------------------------------------------- internals

  private async close(settle = true): Promise<void> {
    if (settle) await this.settle();
    const contract = await this.page.evaluate(captureContract, sharedIds(), CONTRACT_ATTRIBUTES);
    const slice = sliceRecorderLog(await recorderLog(this.page), this.cursor);
    this.cursor = slice.next;
    const count = (code: string) => slice.violations.filter((v) => v.code === code).length;
    const step = this.current;
    this.steps.push({
      index: this.steps.length,
      label: step.label,
      ...contract,
      focusPath: slice.focusPath,
      announced: slice.announcements,
      invariants: { I1: count('I1'), I2: count('I2'), I3: count('I3'), I4: count('I4') },
      requests: step.degraded ? uniqueSorted(step.requests) : sortRequests(step.requests),
      connections: step.degraded ? uniqueSorted(step.connections) : step.connections,
    });
  }

  private async settle(): Promise<void> {
    if (this.netUp) {
      const now = this.virtualNow();
      await this.waitFor(
        () => this.liveSeqSeen >= this.expectedSeq,
        () => `live-sim seq ${this.expectedSeq} (the page has ${this.liveSeqSeen})`,
      );
      await this.waitFor(
        () => this.lastTimeMs === now,
        () => `a GET /time answer of ${now} ms (the last was ${String(this.lastTimeMs)})`,
      );
      for (const id of this.pollIds) {
        const version = await this.stack
          .poll(id)
          .then((p) => p.version)
          .catch(() => null);
        if (version === null) continue;
        await this.waitFor(
          () => (this.tallyVersionSeen.get(id) ?? 0) >= version,
          () =>
            `tally version ${version} of ${id} (the page has ${this.tallyVersionSeen.get(id) ?? 0})`,
        );
      }
    }
    await nextFrame(this.page);
    await nextFrame(this.page);
  }

  private waitFor(done: () => boolean, what: () => string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const signal = AbortSignal.timeout(WAIT_MS);
      const check = () => {
        if (!done()) return;
        this.waiters.delete(check);
        resolve();
      };
      signal.addEventListener('abort', () => {
        this.waiters.delete(check);
        reject(
          new Error(`parity trace: the page did not settle: no ${what()} within ${WAIT_MS} ms`),
        );
      });
      this.waiters.add(check);
      check();
    });
  }

  private notify(): void {
    for (const check of [...this.waiters]) check();
  }

  private onFrame(url: string, payload: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }
    const pathname = url === '' ? '' : new URL(url).pathname;
    if (pathname.startsWith('/live-sim/')) {
      if (message.type === 'snapshot') {
        const s = message.snapshot as { last_seq?: number; poll?: { id?: string | null } };
        this.liveSeqSeen = Math.max(this.liveSeqSeen, s.last_seq ?? 0);
        if (typeof s.poll?.id === 'string') this.pollIds.add(s.poll.id);
      } else if (message.type === 'event') {
        const e = message.event as { seq?: number; type?: string; payload?: { poll_id?: unknown } };
        this.liveSeqSeen = Math.max(this.liveSeqSeen, e.seq ?? 0);
        if (e.type === 'poll_open' && typeof e.payload?.poll_id === 'string')
          this.pollIds.add(e.payload.poll_id);
      }
    } else if (pathname.startsWith('/vote/')) {
      const seen = (id: unknown, version: unknown) => {
        if (typeof id !== 'string' || typeof version !== 'number') return;
        this.tallyVersionSeen.set(id, Math.max(this.tallyVersionSeen.get(id) ?? 0, version));
      };
      if (message.type === 'tally_snapshot' && Array.isArray(message.polls)) {
        for (const p of message.polls as { poll_id?: unknown; version?: unknown }[])
          seen(p.poll_id, p.version);
      } else if (message.type === 'tally' || message.type === 'poll_state') {
        seen(message.poll_id, message.version);
      }
    }
  }

  private async onResponse(response: HTTPResponse): Promise<void> {
    const url = new URL(response.url());
    if (url.pathname !== '/live-sim/time' || response.status() !== 200) return;
    try {
      const body = (await response.json()) as { virtual_ms?: unknown };
      if (typeof body.virtual_ms === 'number') this.lastTimeMs = body.virtual_ms;
    } catch {
      return; // the page went away, or the body was not JSON: nothing to learn
    }
    this.notify();
  }
}
