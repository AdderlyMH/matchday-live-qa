import type { WebSocket } from 'ws';
import type { LiveEvent } from '../domain/events';
import type { Snapshot } from '../domain/state';
import type { MatchEngine } from '../engine/engine';

/** Messages sent on `GET /live`. */
export type LiveMessage =
  | { type: 'snapshot'; snapshot: Snapshot; reset?: true }
  | { type: 'resumed'; from_seq: number }
  | { type: 'event'; event: LiveEvent };

/** Close code sent when a scenario is loaded or reset: clients must reconnect without `since`. */
export const CLOSE_SCENARIO_RESET = 4001;

const OPEN = 1;

/** Tracks connected `/live` sockets and pushes engine deliveries to them. */
export class LiveHub {
  private readonly sockets = new Set<WebSocket>();
  private readonly unsubscribe: () => void;

  constructor(private readonly engine: MatchEngine) {
    this.unsubscribe = engine.onDeliver((events) => {
      for (const event of events) this.broadcast({ type: 'event', event });
    });
  }

  get size(): number {
    return this.sockets.size;
  }

  /**
   * Starts a client off, then adds the socket for live events:
   * - no `since`: a snapshot;
   * - `0 <= since <= last_seq`: `resumed`, then every logged event with seq > since
   *   (no snapshot, nothing at or below since);
   * - `since > last_seq` (a client from an older run): a snapshot with `reset: true`.
   * All of it happens in one synchronous step, so no event can fall between the
   * first message and the subscription, or arrive twice (risks R-02, R-03, R-04).
   */
  join(socket: WebSocket, since: number | undefined): void {
    this.engine.tick(); // catch a running clock up, so last_seq is current
    const lastSeq = this.engine.events().length;

    if (since === undefined) {
      send(socket, { type: 'snapshot', snapshot: this.engine.snapshot() });
    } else if (since <= lastSeq) {
      send(socket, { type: 'resumed', from_seq: since });
      for (const event of this.engine.eventsAfter(since)) send(socket, { type: 'event', event });
    } else {
      send(socket, { type: 'snapshot', reset: true, snapshot: this.engine.snapshot() });
    }
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
  }

  /** Drops every socket without a close handshake, like a network failure (risk R-03). */
  dropAll(): number {
    const count = this.sockets.size;
    for (const socket of this.sockets) socket.terminate();
    this.sockets.clear();
    return count;
  }

  /** Closes every socket cleanly with `code`. */
  closeAll(code: number, reason: string): number {
    const count = this.sockets.size;
    for (const socket of this.sockets) socket.close(code, reason);
    this.sockets.clear();
    return count;
  }

  dispose(): void {
    this.unsubscribe();
    this.dropAll();
  }

  private broadcast(message: LiveMessage): void {
    for (const socket of this.sockets) send(socket, message);
  }
}

function send(socket: WebSocket, message: LiveMessage): void {
  if (socket.readyState === OPEN) socket.send(JSON.stringify(message));
}
