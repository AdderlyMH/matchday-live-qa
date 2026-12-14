import type { Tally } from '../domain/ledger';
import type { TallyNotifier } from '../engine/vote-engine';
import type { PollState, VoteServiceMessage } from '../messages';

/** The parts of a WebSocket the hub uses (a `ws` WebSocket fits). */
export interface HubSocket {
  readonly readyState: number;
  send(data: string): void;
  on(event: 'close', listener: () => void): void;
  close(code: number, reason?: string): void;
}

/** Where the hub reads poll states and tallies from. */
export interface TallySource {
  pollIds(): string[];
  state(pollId: string): PollState;
  tally(pollId: string): Tally;
}

/** Runs a function once the current event-loop turn is over. */
export type Defer = (fn: () => void) => void;

const OPEN = 1;

/** Close code for a new run, the same as live-sim's. */
export const CLOSE_NEW_RUN = 4001;

/**
 * Pushes poll states and tallies to `GET /live` sockets. Accepted votes only
 * mark a poll dirty; dirty polls are flushed once per event-loop turn, so a
 * burst of votes sends at most one tally per poll per turn (R-09).
 */
export class TallyHub implements TallyNotifier {
  private readonly sockets = new Set<HubSocket>();
  private readonly dirty = new Set<string>();
  private flushScheduled = false;

  constructor(
    private readonly source: TallySource,
    private readonly defer: Defer = (fn) => setImmediate(fn),
  ) {}

  get size(): number {
    return this.sockets.size;
  }

  join(socket: HubSocket): void {
    send(socket, {
      type: 'tally_snapshot',
      polls: this.source.pollIds().map((poll_id) => ({
        poll_id,
        state: this.source.state(poll_id),
        ...this.source.tally(poll_id),
      })),
    });
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
  }

  voteAccepted(pollId: string): void {
    this.dirty.add(pollId);
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    this.defer(() => this.flush());
  }

  pollState(pollId: string): void {
    this.broadcast({
      type: 'poll_state',
      poll_id: pollId,
      state: this.source.state(pollId),
      version: this.source.tally(pollId).version,
    });
  }

  /** poll_state closed, then the final tally (which replaces any pending one). */
  pollClosed(pollId: string): void {
    this.dirty.delete(pollId);
    this.pollState(pollId);
    this.broadcast({ type: 'tally', poll_id: pollId, ...this.source.tally(pollId), final: true });
  }

  /** A new run: poll ids and versions start again, so clients must start again from a tally_snapshot. */
  newRun(): void {
    this.closeAll(CLOSE_NEW_RUN, 'new run');
  }

  closeAll(code: number, reason: string): number {
    const count = this.sockets.size;
    const sockets = [...this.sockets];
    this.sockets.clear();
    this.dirty.clear();
    for (const socket of sockets) socket.close(code, reason);
    return count;
  }

  private flush(): void {
    this.flushScheduled = false;
    const polls = [...this.dirty];
    this.dirty.clear();
    for (const pollId of polls) {
      this.broadcast({ type: 'tally', poll_id: pollId, ...this.source.tally(pollId) });
    }
  }

  private broadcast(message: VoteServiceMessage): void {
    for (const socket of this.sockets) send(socket, message);
  }
}

function send(socket: HubSocket, message: VoteServiceMessage): void {
  if (socket.readyState === OPEN) socket.send(JSON.stringify(message));
}
