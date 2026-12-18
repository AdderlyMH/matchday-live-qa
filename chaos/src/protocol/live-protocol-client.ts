/**
 * LiveProtocolClient: a PROTOCOL-LEVEL TEST CLIENT for live-sim `GET /live`.
 * It is NOT the product client (tv-web's LiveClient, the android and ios
 * clients); ADR 0014 says why the experiments use this one.
 *
 * It follows the documented resume protocol (live-sim/README.md) to the
 * letter and records everything, so an experiment can check the protocol
 * itself under network faults:
 *
 * - First connection, or after close code 4001: no query. The snapshot sets
 *   the state (run, last seq). After any other close: `since=<applied>&run=<run>`.
 * - `resumed` keeps the state. A snapshot with `reset: true` drops it.
 * - Events are deduplicated by id and seq: seq <= applied is a duplicate (not
 *   applied, counted). An event ahead of applied+1 is a gap. Neither is healed:
 *   a gap is recorded as a violation and not applied, so a broken resume shows
 *   up in the result instead of being papered over (the product client would
 *   reconnect to fill it).
 * - Every message is parsed with live-sim's own strict schema
 *   (`LiveMessageSchema`): anything that is not exactly what live-sim sends
 *   (cut, merged, corrupted) is recorded as invalid and never applied.
 *
 * Every received message is kept with its arrival order, the connection it
 * came on, its arrival time and its size.
 */
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { LiveMessageSchema } from '@matchday/live-sim/contract';
import type { z } from 'zod';
import { Observable } from './observable';

export type LiveMessage = z.infer<typeof LiveMessageSchema>;
export type LiveEvent = Extract<LiveMessage, { type: 'event' }>['event'];
export type LiveSnapshot = Extract<LiveMessage, { type: 'snapshot' }>['snapshot'];

/** live-sim closes every socket with this code on a load or reset (a new run). */
export const CLOSE_NEW_RUN = 4001;

export type RecordOutcome =
  /** snapshot (no reset) on a fresh connection: the state starts here */
  | 'start'
  /** snapshot with reset: the state was dropped and starts again */
  | 'reset'
  /** resumed: state kept */
  | 'resume'
  | 'applied'
  /** seq at or below the applied seq, same id: not applied */
  | 'duplicate'
  /** a protocol violation; see the record's detail */
  | 'violation'
  /** not valid JSON, or not exactly a live-sim message: never applied */
  | 'invalid';

export interface MessageRecord {
  /** 1, 2, … over the client's whole life, in arrival order. */
  order: number;
  /** Index into `connections`. */
  connection: number;
  /** ms since the client was created. */
  atMs: number;
  bytes: number;
  type: string | null;
  seq: number | null;
  outcome: RecordOutcome;
  detail?: string;
}

export interface ConnectionRecord {
  index: number;
  /** The resume query sent, or null for a fresh connection. */
  resume: { since: number; run: number } | null;
  openedAtMs: number;
  /** How live-sim started this connection off. */
  first: 'snapshot' | 'reset' | 'resumed' | null;
  messages: number;
  closeCode: number | null;
  error: string | null;
  closedAtMs: number | null;
}

export interface LiveProtocolClientOptions {
  /** ws(s) base URL, for example ws://127.0.0.1:6000 (the proxy). */
  url: string;
  /**
   * Reconnect after a drop on its own with a doubling backoff, or wait for the
   * experiment to call `connect()` ('manual').
   */
  reconnect: { initialMs: number; maxMs: number } | 'manual';
}

export class LiveProtocolClient extends Observable {
  readonly records: MessageRecord[] = [];
  readonly connections: ConnectionRecord[] = [];
  /** Protocol violations, in order. Empty in a healthy run. */
  readonly violations: string[] = [];
  /** Events applied since the state last started (first snapshot or reset), in order. */
  events: LiveEvent[] = [];
  /** The snapshot's last_seq when the state last started. */
  baseSeq = 0;
  run: number | null = null;
  appliedSeq = 0;
  duplicates = 0;
  resets = 0;
  resumes = 0;

  private readonly createdAt = performance.now();
  private socket: WebSocket | null = null;
  private current: ConnectionRecord | null = null;
  private fresh = true;
  private stopped = false;
  private failures = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly appliedIds = new Map<number, string>();

  constructor(private readonly options: LiveProtocolClientOptions) {
    super();
  }

  /** True while a socket is open and live-sim has started it off. */
  get connected(): boolean {
    return this.current !== null && this.current.first !== null && this.current.closeCode === null;
  }

  get lastConnection(): ConnectionRecord | undefined {
    return this.connections.at(-1);
  }

  /** Opens a connection: with `since` and `run` when it has a state to resume, else fresh. */
  connect(): void {
    if (this.stopped) throw new Error('LiveProtocolClient is stopped');
    if (this.socket) throw new Error('LiveProtocolClient is already connected');
    this.clearReconnect();
    const resume =
      !this.fresh && this.run !== null ? { since: this.appliedSeq, run: this.run } : null;
    const url = resume
      ? `${this.options.url}/live?since=${resume.since}&run=${resume.run}`
      : `${this.options.url}/live`;
    const record: ConnectionRecord = {
      index: this.connections.length,
      resume,
      openedAtMs: this.now(),
      first: null,
      messages: 0,
      closeCode: null,
      error: null,
      closedAtMs: null,
    };
    this.connections.push(record);
    this.current = record;
    const socket = new WebSocket(url, { handshakeTimeout: 10_000 });
    this.socket = socket;
    socket.on('message', (data: WebSocket.RawData) => {
      if (this.socket === socket) this.receive(record, rawToString(data));
    });
    socket.on('error', (error: Error & { code?: string }) => {
      record.error ??= error.code ?? error.message;
    });
    socket.on('close', (code: number) => {
      if (this.socket !== socket) return;
      this.closed(record, code);
    });
    this.changed();
  }

  stop(): void {
    this.stopped = true;
    this.clearReconnect();
    const socket = this.socket;
    this.socket = null;
    if (this.current && this.current.closeCode === null) {
      this.current.closeCode = 1000;
      this.current.closedAtMs = this.now();
    }
    socket?.terminate();
  }

  /** Closes the socket from the client side, like a client that lost the network. */
  drop(): void {
    this.socket?.terminate();
  }

  describeState(): string {
    const last = this.lastConnection;
    return [
      `run=${this.run} applied=${this.appliedSeq} base=${this.baseSeq} events=${this.events.length}`,
      `connections=${this.connections.length} last=${last ? JSON.stringify(last) : 'none'}`,
      `duplicates=${this.duplicates} resets=${this.resets} resumes=${this.resumes}`,
      `violations=${JSON.stringify(this.violations)}`,
    ].join('\n');
  }

  private now(): number {
    return Math.round((performance.now() - this.createdAt) * 1000) / 1000;
  }

  private record(
    connection: ConnectionRecord,
    bytes: number,
    fields: Pick<MessageRecord, 'type' | 'seq' | 'outcome'> & { detail?: string },
  ): void {
    this.records.push({
      order: this.records.length + 1,
      connection: connection.index,
      atMs: this.now(),
      bytes,
      ...fields,
    });
  }

  private violation(
    connection: ConnectionRecord,
    bytes: number,
    message: LiveMessage | null,
    detail: string,
  ): void {
    this.violations.push(`connection ${connection.index}: ${detail}`);
    const seq = message?.type === 'event' ? message.event.seq : null;
    this.record(connection, bytes, {
      type: message?.type ?? null,
      seq,
      outcome: 'violation',
      detail,
    });
  }

  private receive(connection: ConnectionRecord, text: string): void {
    connection.messages += 1;
    const bytes = Buffer.byteLength(text);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      this.violations.push(`connection ${connection.index}: invalid JSON (${bytes} bytes)`);
      this.record(connection, bytes, {
        type: null,
        seq: null,
        outcome: 'invalid',
        detail: text.slice(0, 120),
      });
      this.changed();
      return;
    }
    const parsed = LiveMessageSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const detail = `not a live-sim message: ${issue ? `${issue.path.join('.')} ${issue.message}` : ''}`;
      this.violations.push(`connection ${connection.index}: ${detail}`);
      this.record(connection, bytes, { type: typeOf(json), seq: null, outcome: 'invalid', detail });
      this.changed();
      return;
    }
    this.handle(connection, bytes, parsed.data);
    this.changed();
  }

  private handle(connection: ConnectionRecord, bytes: number, message: LiveMessage): void {
    const first = connection.first === null;
    switch (message.type) {
      case 'snapshot': {
        if (!first) {
          this.violation(connection, bytes, message, 'snapshot after the first message');
          return;
        }
        const reset = message.reset === true;
        if (connection.resume && !reset) {
          this.violation(connection, bytes, message, 'snapshot without reset on a resume');
          return;
        }
        if (!connection.resume && reset) {
          this.violation(connection, bytes, message, 'reset snapshot on a fresh connection');
          return;
        }
        connection.first = reset ? 'reset' : 'snapshot';
        if (reset) this.resets += 1;
        this.startState(message.snapshot);
        this.started();
        this.record(connection, bytes, {
          type: 'snapshot',
          seq: null,
          outcome: reset ? 'reset' : 'start',
        });
        return;
      }
      case 'resumed': {
        if (!first) {
          this.violation(connection, bytes, message, 'resumed after the first message');
          return;
        }
        if (!connection.resume) {
          this.violation(connection, bytes, message, 'resumed on a fresh connection');
          return;
        }
        if (message.run !== connection.resume.run || message.from_seq !== connection.resume.since) {
          this.violation(
            connection,
            bytes,
            message,
            `resumed run ${message.run} from ${message.from_seq}, asked run ${connection.resume.run} since ${connection.resume.since}`,
          );
          return;
        }
        connection.first = 'resumed';
        this.resumes += 1;
        this.started();
        this.record(connection, bytes, { type: 'resumed', seq: null, outcome: 'resume' });
        return;
      }
      case 'event': {
        const { event } = message;
        if (first) {
          this.violation(
            connection,
            bytes,
            message,
            `event seq ${event.seq} before snapshot or resumed`,
          );
          return;
        }
        if (event.seq <= this.appliedSeq) {
          const known = this.appliedIds.get(event.seq);
          if (known !== undefined && known !== event.id) {
            this.violation(
              connection,
              bytes,
              message,
              `seq ${event.seq} came as ${event.id}, applied as ${known}`,
            );
            return;
          }
          this.duplicates += 1;
          this.record(connection, bytes, { type: 'event', seq: event.seq, outcome: 'duplicate' });
          return;
        }
        if (event.seq !== this.appliedSeq + 1) {
          this.violation(
            connection,
            bytes,
            message,
            `gap: seq ${event.seq} after ${this.appliedSeq}`,
          );
          return;
        }
        this.appliedSeq = event.seq;
        this.appliedIds.set(event.seq, event.id);
        this.events.push(event);
        this.record(connection, bytes, { type: 'event', seq: event.seq, outcome: 'applied' });
        return;
      }
    }
  }

  private startState(snapshot: LiveSnapshot): void {
    this.run = snapshot.run;
    this.appliedSeq = snapshot.last_seq;
    this.baseSeq = snapshot.last_seq;
    this.events = [];
    this.appliedIds.clear();
  }

  private started(): void {
    this.fresh = false;
    this.failures = 0;
  }

  private closed(connection: ConnectionRecord, code: number): void {
    this.socket = null;
    connection.closeCode = code;
    connection.closedAtMs = this.now();
    if (code === CLOSE_NEW_RUN) this.fresh = true;
    this.changed();
    if (this.stopped || this.options.reconnect === 'manual') return;
    const { initialMs, maxMs } = this.options.reconnect;
    const delay = code === CLOSE_NEW_RUN ? 0 : Math.min(maxMs, initialMs * 2 ** this.failures);
    this.failures += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.connect();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
}

/** A ws message as text, whatever form ws hands it over in. */
export function rawToString(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

function typeOf(json: unknown): string | null {
  if (typeof json === 'object' && json !== null && 'type' in json) {
    const { type } = json;
    return typeof type === 'string' ? type : null;
  }
  return null;
}
