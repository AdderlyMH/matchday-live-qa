import WebSocket from 'ws';
import { LiveSimMessageSchema } from '../messages';
import type { LiveSimEventMessage, LiveSimSnapshotMessage } from '../messages';
import { backoffDelay } from './scheduler';
import type { Cancel, Scheduler } from './scheduler';

export type LiveSimEvent = LiveSimEventMessage;
export type LiveSimSnapshot = LiveSimSnapshotMessage;

/** live-sim close code meaning "new run": drop everything and reconnect without since. */
export const CLOSE_NEW_RUN = 4001;

/** The few socket operations the link needs; production wraps `ws`, tests use a fake. */
export interface LinkSocket {
  onOpen(listener: () => void): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: (code: number) => void): void;
  close(): void;
  terminate(): void;
}

export type SocketFactory = (url: string) => LinkSocket;

export const wsSocketFactory: SocketFactory = (url) => {
  const socket = new WebSocket(url);
  // A close event always follows an error; the link reconnects on close.
  socket.on('error', () => undefined);
  return {
    onOpen: (listener) => socket.on('open', listener),
    onMessage: (listener) =>
      socket.on('message', (data) => listener((data as Buffer).toString('utf8'))),
    onClose: (listener) => socket.on('close', (code) => listener(code)),
    close: () => socket.close(),
    terminate: () => socket.terminate(),
  };
};

/** What the link calls, always one at a time and in seq order. */
export interface LinkHandler {
  /** A new live-sim run: drop every poll and vote. */
  onNewRun(): void;
  /** First message of a connection without `since` (or after a reset): sync from it. */
  onSnapshot(snapshot: LiveSimSnapshot): void | Promise<void>;
  /** The next event in seq order. Throwing drops the connection; the event is retried after resume. */
  onEvent(event: LiveSimEvent): void | Promise<void>;
}

export interface LinkLogger {
  info(message: string): void;
  warn(message: string): void;
}

const silent: LinkLogger = { info: () => undefined, warn: () => undefined };

export interface LinkOptions {
  liveSimUrl: string;
  handler: LinkHandler;
  scheduler: Scheduler;
  socketFactory?: SocketFactory;
  logger?: LinkLogger;
}

interface Waiter {
  seq: number;
  minRun: number;
  done: (reached: boolean) => void;
}

/**
 * Follows live-sim's `GET /live` feed as a client.
 *
 * - Tracks `appliedSeq`: the highest seq whose event has been fully applied.
 * - Applies events strictly in seq order, one at a time; holds back an event
 *   that arrives early and drops one at or below `appliedSeq` (R-04).
 * - Follows live-sim's run id: learned from the snapshot, sent back as
 *   `run` with `since` on every reconnect, so live-sim can tell a resume
 *   from a client of another run.
 * - Reconnects after any disconnect, with backoff, using
 *   `since=<appliedSeq>&run=<run>`. `resumed` keeps state; a snapshot with
 *   `reset: true` or close code 4001 means a new run (R-02, R-03).
 * - Connects without `since` until it has synced once in the current run.
 */
export class LiveSimLink {
  appliedSeq = 0;
  /** live-sim run being followed, from its snapshot; 0 until the first sync. */
  run = 0;
  status: 'connected' | 'connecting' = 'connecting';

  private synced = false;
  private socket: LinkSocket | undefined;
  private socketGen = 0;
  private socketReady = false;
  private attempt = 0;
  private cancelReconnect: Cancel | undefined;
  private stopped = true;
  private chain: Promise<void> = Promise.resolve();
  private readonly buffer = new Map<number, LiveSimEvent>();
  private readonly waiters = new Set<Waiter>();
  private readonly socketFactory: SocketFactory;
  private readonly logger: LinkLogger;
  private readonly wsBase: string;

  constructor(private readonly options: LinkOptions) {
    this.socketFactory = options.socketFactory ?? wsSocketFactory;
    this.logger = options.logger ?? silent;
    this.wsBase = options.liveSimUrl.replace(/^http/, 'ws').replace(/\/+$/, '');
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.cancelReconnect?.();
    this.cancelReconnect = undefined;
    this.dropSocket();
    for (const waiter of this.waiters) waiter.done(false);
    this.waiters.clear();
  }

  /** A fresh start: new run, then reconnect at once without `since`. */
  restart(): void {
    this.cancelReconnect?.();
    this.cancelReconnect = undefined;
    this.dropSocket();
    this.enqueue(() => {
      this.newRun();
      if (!this.stopped) this.connect();
    });
  }

  /** Resolves when every message received so far has been handled. */
  async idle(): Promise<void> {
    let current: Promise<void>;
    do {
      current = this.chain;
      await current;
    } while (current !== this.chain);
  }

  /** Resolves true once connected with `run >= minRun` and `appliedSeq >= seq`, false on timeout. */
  waitForSeq(seq: number, minRun: number, timeoutMs: number): Promise<boolean> {
    if (this.reached(seq, minRun)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiter: Waiter = {
        seq,
        minRun,
        done: (reached) => {
          clearTimeout(timer);
          this.waiters.delete(waiter);
          resolve(reached);
        },
      };
      const timer = setTimeout(() => waiter.done(false), timeoutMs);
      this.waiters.add(waiter);
    });
  }

  private reached(seq: number, minRun: number): boolean {
    return this.status === 'connected' && this.run >= minRun && this.appliedSeq >= seq;
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) {
      if (this.reached(waiter.seq, waiter.minRun)) waiter.done(true);
    }
  }

  private enqueue(step: () => void | Promise<void>): void {
    this.chain = this.chain.then(step).catch((error: unknown) => {
      this.logger.warn(`live-sim link: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private connect(): void {
    const gen = ++this.socketGen;
    this.socketReady = false;
    this.buffer.clear();
    this.status = 'connecting';
    const resume = this.synced ? `?since=${this.appliedSeq}&run=${this.run}` : '';
    const url = `${this.wsBase}/live${resume}`;
    const socket = this.socketFactory(url);
    this.socket = socket;
    socket.onOpen(() => this.logger.info(`live-sim link: connected to ${url}`));
    socket.onMessage((text) => {
      if (gen === this.socketGen) this.enqueue(() => this.handleMessage(gen, text));
    });
    socket.onClose((code) => {
      if (gen !== this.socketGen) return;
      this.socketGen++;
      this.socket = undefined;
      this.status = 'connecting';
      this.enqueue(() => this.handleClose(code));
    });
  }

  private dropSocket(): void {
    const socket = this.socket;
    this.socketGen++;
    this.socket = undefined;
    this.status = 'connecting';
    socket?.close();
  }

  private handleClose(code: number): void {
    this.logger.warn(`live-sim link: connection closed (${code})`);
    if (code === CLOSE_NEW_RUN) this.newRun();
    if (this.stopped) return;
    const delay = backoffDelay(this.attempt++);
    this.cancelReconnect = this.options.scheduler.schedule(delay, () => {
      this.cancelReconnect = undefined;
      if (!this.stopped) this.connect();
    });
  }

  private async handleMessage(gen: number, text: string): Promise<void> {
    if (gen !== this.socketGen) return;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      this.logger.warn('live-sim link: ignored a message that is not JSON');
      return;
    }
    const parsed = LiveSimMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.logger.warn('live-sim link: ignored a message it does not understand');
      return;
    }
    const message = parsed.data;

    if (message.type === 'snapshot') {
      if (message.reset) this.newRun();
      await this.options.handler.onSnapshot(message.snapshot);
      this.appliedSeq = message.snapshot.last_seq;
      this.run = message.snapshot.run;
      this.markReady();
    } else if (message.type === 'resumed') {
      this.run = message.run; // live-sim only resumes the run we asked for
      this.markReady();
    } else if (this.socketReady) {
      const { event } = message;
      if (event.seq <= this.appliedSeq || this.buffer.has(event.seq)) return; // duplicate (R-04)
      this.buffer.set(event.seq, event);
      await this.drain(gen);
    }
  }

  private markReady(): void {
    this.socketReady = true;
    this.synced = true;
    this.status = 'connected';
    this.attempt = 0;
    for (const seq of this.buffer.keys()) if (seq <= this.appliedSeq) this.buffer.delete(seq);
    this.notify();
  }

  private async drain(gen: number): Promise<void> {
    let next = this.buffer.get(this.appliedSeq + 1);
    while (next && gen === this.socketGen) {
      this.buffer.delete(next.seq);
      try {
        await this.options.handler.onEvent(next);
      } catch (error) {
        this.logger.warn(
          `live-sim link: could not apply ${next.id} (${error instanceof Error ? error.message : String(error)}); reconnecting`,
        );
        this.socket?.terminate();
        return;
      }
      this.appliedSeq = next.seq;
      this.notify();
      next = this.buffer.get(this.appliedSeq + 1);
    }
  }

  private newRun(): void {
    this.appliedSeq = 0;
    this.synced = false;
    this.buffer.clear();
    this.options.handler.onNewRun();
    this.notify();
  }
}
