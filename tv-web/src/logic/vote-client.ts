/**
 * Follows vote-service's `/live` tally push (vote-service/README.md): the
 * first message is a `tally_snapshot`, then `poll_state` and `tally`. A tally
 * with a lower version than the one held is dropped (R-04). Close code 4001 is
 * a new run: reconnect at once, the new tally_snapshot replaces everything.
 * Other drops reconnect with backoff.
 */
import { parseVoteMessage } from './messages';
import type { VoteMessage } from './messages';
import { backoffDelay } from './scheduler';
import type { Cancel, Scheduler } from './scheduler';
import type { ClientSocket, ConnectionStatus, SocketFactory } from './socket';
import { CLOSE_NEW_RUN } from './live-client';

export interface PollTally {
  pollId: string;
  /** vote-service's view of the poll: not_open, open, closed (or a value this client does not know). */
  state: string | null;
  counts: Record<string, number>;
  total: number;
  version: number;
}

export type TallyState = Readonly<Record<string, PollTally>>;

const STATE_RANK: Record<string, number> = { not_open: 0, open: 1, closed: 2 };

/** Pure: the tallies after one message. */
export function reduceTallies(state: TallyState, message: VoteMessage): TallyState {
  switch (message.type) {
    case 'tally_snapshot':
      return Object.fromEntries(
        message.polls.map((p) => [
          p.poll_id,
          {
            pollId: p.poll_id,
            state: p.state,
            counts: { ...p.counts },
            total: p.total,
            version: p.version,
          },
        ]),
      );
    case 'poll_state': {
      const held = state[message.poll_id];
      const heldRank = STATE_RANK[held?.state ?? ''] ?? -1;
      const newRank = STATE_RANK[message.state] ?? heldRank;
      if (held && newRank < heldRank) return state; // moves forward only
      return {
        ...state,
        [message.poll_id]: {
          pollId: message.poll_id,
          counts: held?.counts ?? {},
          total: held?.total ?? 0,
          version: Math.max(held?.version ?? 0, message.version),
          state: message.state,
        },
      };
    }
    case 'tally': {
      const held = state[message.poll_id];
      if (held && message.version < held.version) return state; // stale (R-04)
      return {
        ...state,
        [message.poll_id]: {
          pollId: message.poll_id,
          state: held?.state ?? null,
          counts: { ...message.counts },
          total: message.total,
          version: message.version,
        },
      };
    }
  }
}

export interface VoteClientOptions {
  /** ws(s) URL of vote-service `/live`. */
  url: string;
  createSocket: SocketFactory;
  scheduler: Scheduler;
  onTallies: (tallies: TallyState) => void;
  onStatus: (status: ConnectionStatus) => void;
}

export class VoteClient {
  private socket: ClientSocket | null = null;
  private stopped = true;
  private status: ConnectionStatus | null = null;
  private tallies: TallyState = {};
  private failures = 0;
  private cancelReconnect: Cancel | null = null;

  constructor(private readonly options: VoteClientOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.setStatus('connecting');
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.cancelReconnect?.();
    this.cancelReconnect = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.stopped || this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }

  private connect(): void {
    this.cancelReconnect = null;
    if (this.stopped) return;
    const socket = this.options.createSocket(this.options.url);
    this.socket = socket;
    socket.onMessage((data) => {
      if (this.socket === socket) this.receive(data);
    });
    socket.onClose((code) => {
      if (this.socket === socket) this.closed(code);
    });
    socket.onOpen(() => undefined);
  }

  private receive(data: unknown): void {
    const message = parseVoteMessage(data);
    if (!message) return; // unknown or broken: ignored (R-08)
    if (message.type === 'tally_snapshot') {
      this.failures = 0;
      this.setStatus('connected');
    }
    const next = reduceTallies(this.tallies, message);
    if (next === this.tallies) return;
    this.tallies = next;
    this.options.onTallies(next);
  }

  private closed(code: number): void {
    this.socket = null;
    if (this.stopped) return;
    if (this.status === 'connected') this.setStatus('reconnecting');
    if (code === CLOSE_NEW_RUN) {
      this.failures = 0;
      this.cancelReconnect = this.options.scheduler.schedule(0, () => this.connect());
      return;
    }
    const delay = backoffDelay(this.failures);
    this.failures += 1;
    this.cancelReconnect = this.options.scheduler.schedule(delay, () => this.connect());
  }
}
