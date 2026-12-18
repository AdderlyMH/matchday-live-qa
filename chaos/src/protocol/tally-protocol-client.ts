/**
 * TallyProtocolClient: a PROTOCOL-LEVEL TEST CLIENT for vote-service
 * `GET /live` (the tally push). NOT the product client. It records every
 * message (parsed with vote-service's own strict schema), keeps the highest
 * tally per poll by version (a lower version is dropped and counted, as
 * vote-service/README.md tells clients to), and reconnects on its own after a
 * drop, so it can follow a vote-service restart.
 */
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { VoteServiceMessageSchema } from '@matchday/vote-service/contract';
import type { z } from 'zod';
import { rawToString } from './live-protocol-client';
import { Observable } from './observable';

export type VoteServiceMessage = z.infer<typeof VoteServiceMessageSchema>;

export interface PollTally {
  pollId: string;
  state: string | null;
  counts: Record<string, number>;
  total: number;
  version: number;
  final: boolean;
}

export interface TallyRecord {
  order: number;
  connection: number;
  atMs: number;
  type: string | null;
  pollId: string | null;
  version: number | null;
  outcome: 'applied' | 'stale' | 'invalid';
}

export interface TallyProtocolClientOptions {
  /** ws(s) base URL, for example ws://127.0.0.1:6100 (the proxy). */
  url: string;
  reconnect: { initialMs: number; maxMs: number };
}

export class TallyProtocolClient extends Observable {
  readonly records: TallyRecord[] = [];
  readonly tallies = new Map<string, PollTally>();
  /** Close codes, one per connection that closed. */
  readonly closes: number[] = [];
  /** tally_snapshot messages received (one per successful connection). */
  snapshots = 0;
  stale = 0;
  invalid = 0;
  connections = 0;

  private readonly createdAt = performance.now();
  private socket: WebSocket | null = null;
  private stopped = false;
  private failures = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly options: TallyProtocolClientOptions) {
    super();
  }

  start(): void {
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const socket = this.socket;
    this.socket = null;
    socket?.terminate();
  }

  tally(pollId: string): PollTally | undefined {
    return this.tallies.get(pollId);
  }

  describeState(): string {
    return `connections=${this.connections} snapshots=${this.snapshots} closes=${JSON.stringify(this.closes)} stale=${this.stale} invalid=${this.invalid} tallies=${JSON.stringify([...this.tallies.values()])}`;
  }

  private open(): void {
    this.timer = null;
    if (this.stopped) return;
    const index = this.connections;
    this.connections += 1;
    const socket = new WebSocket(`${this.options.url}/live`, { handshakeTimeout: 10_000 });
    this.socket = socket;
    socket.on('message', (data: WebSocket.RawData) => {
      if (this.socket === socket) this.receive(index, rawToString(data));
    });
    socket.on('error', () => undefined); // the close that follows is what counts
    socket.on('close', (code: number) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.closes.push(code);
      this.changed();
      if (this.stopped) return;
      const { initialMs, maxMs } = this.options.reconnect;
      const delay = Math.min(maxMs, initialMs * 2 ** this.failures);
      this.failures += 1;
      this.timer = setTimeout(() => this.open(), delay);
    });
  }

  private receive(connection: number, text: string): void {
    const base = { order: this.records.length + 1, connection, atMs: this.now() };
    let message: VoteServiceMessage;
    try {
      const parsed = VoteServiceMessageSchema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new Error('not a vote-service message');
      message = parsed.data;
    } catch {
      this.invalid += 1;
      this.records.push({ ...base, type: null, pollId: null, version: null, outcome: 'invalid' });
      this.changed();
      return;
    }
    switch (message.type) {
      case 'tally_snapshot':
        this.snapshots += 1;
        this.failures = 0;
        this.tallies.clear();
        for (const poll of message.polls) {
          this.tallies.set(poll.poll_id, {
            pollId: poll.poll_id,
            state: poll.state,
            counts: { ...poll.counts },
            total: poll.total,
            version: poll.version,
            final: poll.state === 'closed',
          });
        }
        this.records.push({
          ...base,
          type: message.type,
          pollId: null,
          version: null,
          outcome: 'applied',
        });
        break;
      case 'poll_state': {
        const held = this.tallies.get(message.poll_id);
        this.tallies.set(message.poll_id, {
          pollId: message.poll_id,
          state: message.state,
          counts: held?.counts ?? {},
          total: held?.total ?? 0,
          version: Math.max(held?.version ?? 0, message.version),
          final: held?.final ?? false,
        });
        this.records.push({
          ...base,
          type: message.type,
          pollId: message.poll_id,
          version: message.version,
          outcome: 'applied',
        });
        break;
      }
      case 'tally': {
        const held = this.tallies.get(message.poll_id);
        if (held && message.version < held.version) {
          this.stale += 1;
          this.records.push({
            ...base,
            type: message.type,
            pollId: message.poll_id,
            version: message.version,
            outcome: 'stale',
          });
          break;
        }
        this.tallies.set(message.poll_id, {
          pollId: message.poll_id,
          state: held?.state ?? null,
          counts: { ...message.counts },
          total: message.total,
          version: message.version,
          final: message.final === true,
        });
        this.records.push({
          ...base,
          type: message.type,
          pollId: message.poll_id,
          version: message.version,
          outcome: 'applied',
        });
        break;
      }
    }
    this.changed();
  }

  private now(): number {
    return Math.round((performance.now() - this.createdAt) * 1000) / 1000;
  }
}
