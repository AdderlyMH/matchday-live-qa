/**
 * Follows live-sim's `/live` feed, by the rules in live-sim/README.md.
 *
 * - First connection, or after close code 4001 (a new run): no `since`. The
 *   snapshot replaces state and resets the applied seq.
 * - After any other drop: `since=<applied seq>&run=<run>`. `resumed` keeps
 *   state; a snapshot with `reset: true` drops it.
 * - Events with seq <= applied are dropped (duplicates, R-04). Events ahead of
 *   applied+1 wait in a buffer until the gap is filled, then go out in seq
 *   order (out-of-order arrival, R-01/R-04). A gap open for GAP_TIMEOUT_MS
 *   forces a reconnect with `since`, and the replay fills it.
 * - Everything accepted before the next frame goes out as ONE batch, so the UI
 *   renders once: ad_break_end and poll_open of the same tick paint together
 *   when both arrive before the frame. They are two messages: when a frame
 *   comes between them, the poll paints one frame later, which R-01 allows
 *   ("within one frame of ad-overlay being hidden"); never with the ad.
 * - Reconnects back off from 250 ms to 5 s.
 */
import { parseLiveMessage } from './messages';
import type { LiveEvent, Snapshot } from './messages';
import { backoffDelay } from './scheduler';
import type { Cancel, Scheduler } from './scheduler';
import type { ClientSocket, ConnectionStatus, SocketFactory } from './socket';

export const GAP_TIMEOUT_MS = 2000;
/** live-sim closes every socket with this code when a scenario is loaded or reset. */
export const CLOSE_NEW_RUN = 4001;

export interface LiveBatch {
  /** Applied first, when present: it replaces the client state. */
  snapshot: { snapshot: Snapshot; reset: boolean } | null;
  /** Then these, in seq order, with no gaps and no duplicates. */
  events: LiveEvent[];
  /**
   * Only on a batch with a snapshot: true if the socket that sent it is still
   * open. The client counts as connected from this batch on, so the
   * connection banner goes in the same state change that paints the snapshot.
   */
  connected?: boolean;
}

export interface LiveClientOptions {
  /** ws(s) URL of live-sim `/live`, without a query. */
  url: string;
  createSocket: SocketFactory;
  scheduler: Scheduler;
  onBatch: (batch: LiveBatch) => void;
  onStatus: (status: ConnectionStatus) => void;
  /**
   * Runs before every connection without `since` (first one, new run), for
   * example to fetch the poll configuration. A rejection counts as a failed
   * attempt and is retried with backoff.
   */
  prepare?: () => Promise<void>;
}

export class LiveClient {
  private socket: ClientSocket | null = null;
  private stopped = true;
  private status: ConnectionStatus | null = null;
  private runId: number | null = null;
  /** Highest seq accepted into a batch (applied, or about to be at the next frame). */
  private accepted = 0;
  /** No message yet on the current socket. */
  private awaitingFirst = true;
  /** Next connection goes without since. */
  private fresh = true;
  private failures = 0;
  /** A snapshot arrived on the open socket: report "connected" with its batch. */
  private connectOnFlush = false;
  private readonly buffer = new Map<number, LiveEvent>();
  private pending: LiveBatch = { snapshot: null, events: [] };
  private cancelFrame: Cancel | null = null;
  private cancelGap: Cancel | null = null;
  private cancelReconnect: Cancel | null = null;

  constructor(private readonly options: LiveClientOptions) {}

  get appliedSeq(): number {
    return this.accepted;
  }

  get run(): number | null {
    return this.runId;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.setStatus('connecting');
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.cancelFrame?.();
    this.cancelGap?.();
    this.cancelReconnect?.();
    this.cancelFrame = this.cancelGap = this.cancelReconnect = null;
    this.detach()?.close();
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.stopped || this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }

  private connect(): void {
    this.cancelReconnect = null;
    if (this.stopped) return;
    const resume = !this.fresh && this.runId !== null;
    if (resume || !this.options.prepare) {
      this.open(resume);
      return;
    }
    this.options.prepare().then(
      () => this.open(false),
      () => this.failed(),
    );
  }

  private open(resume: boolean): void {
    if (this.stopped) return;
    const url = resume
      ? `${this.options.url}?since=${this.accepted}&run=${this.runId}`
      : this.options.url;
    const socket = this.options.createSocket(url);
    this.socket = socket;
    this.awaitingFirst = true;
    this.buffer.clear();
    socket.onMessage((data) => {
      if (this.socket === socket) this.receive(data);
    });
    socket.onClose((code) => {
      if (this.socket === socket) this.closed(code);
    });
    socket.onOpen(() => undefined);
  }

  /** Forgets the current socket so its close is not treated as a drop. */
  private detach(): ClientSocket | null {
    const socket = this.socket;
    this.socket = null;
    return socket;
  }

  private receive(data: unknown): void {
    const message = parseLiveMessage(data);
    if (!message) return; // unknown or broken: ignored (R-08)

    switch (message.type) {
      case 'snapshot':
        this.pending = {
          snapshot: { snapshot: message.snapshot, reset: message.reset },
          events: [],
        };
        this.accepted = message.snapshot.last_seq;
        this.runId = message.snapshot.run;
        this.buffer.clear();
        this.clearGap();
        this.firstMessage();
        this.connectOnFlush = true;
        this.requestFrame();
        return;
      case 'resumed':
        if (message.run !== this.runId) {
          // Not our run: never resume into it. Start again from a snapshot.
          this.fresh = true;
          this.detach()?.close();
          this.cancelReconnect = this.options.scheduler.schedule(0, () => this.connect());
          return;
        }
        this.firstMessage();
        this.setStatus('connected'); // state is kept and already on screen
        return;
      case 'event':
        if (this.awaitingFirst) return;
        this.accept(message.event);
        return;
    }
  }

  private firstMessage(): void {
    this.awaitingFirst = false;
    this.fresh = false;
    this.failures = 0;
  }

  private accept(event: LiveEvent): void {
    if (event.seq <= this.accepted || this.buffer.has(event.seq)) return; // duplicate (R-04)
    this.buffer.set(event.seq, event);
    let drained = false;
    for (
      let next = this.buffer.get(this.accepted + 1);
      next;
      next = this.buffer.get(this.accepted + 1)
    ) {
      this.buffer.delete(next.seq);
      this.pending.events.push(next);
      this.accepted = next.seq;
      drained = true;
    }
    if (drained) this.requestFrame();
    if (this.buffer.size === 0) this.clearGap();
    else
      this.cancelGap ??= this.options.scheduler.schedule(GAP_TIMEOUT_MS, () => this.gapTimedOut());
  }

  private clearGap(): void {
    this.cancelGap?.();
    this.cancelGap = null;
  }

  private gapTimedOut(): void {
    this.cancelGap = null;
    this.buffer.clear();
    this.detach()?.close();
    this.connect(); // with since: the replay fills the gap
  }

  private requestFrame(): void {
    this.cancelFrame ??= this.options.scheduler.frame(() => this.flush());
  }

  private flush(): void {
    this.cancelFrame = null;
    const batch = this.pending;
    this.pending = { snapshot: null, events: [] };
    const connected = this.connectOnFlush;
    this.connectOnFlush = false;
    if (batch.snapshot) {
      this.options.onBatch({ ...batch, connected });
      if (connected) this.setStatus('connected');
    } else if (batch.events.length > 0) {
      this.options.onBatch(batch);
    }
  }

  private closed(code: number): void {
    this.socket = null;
    this.connectOnFlush = false;
    this.clearGap();
    this.buffer.clear();
    if (this.stopped) return;
    if (code === CLOSE_NEW_RUN) {
      this.fresh = true;
      this.failures = 0;
      this.setStatus('reconnecting');
      this.cancelReconnect = this.options.scheduler.schedule(0, () => this.connect());
      return;
    }
    this.failed();
  }

  private failed(): void {
    if (this.stopped) return;
    if (this.status === 'connected') this.setStatus('reconnecting');
    const delay = backoffDelay(this.failures);
    this.failures += 1;
    this.cancelReconnect = this.options.scheduler.schedule(delay, () => this.connect());
  }
}
