import WebSocket from 'ws';
import type { LiveEvent } from '../../src/domain/events';
import type { LiveSnapshot } from '../../src/engine/engine';
import type { LiveMessage } from '../../src/server/live-hub';

export interface CloseInfo {
  code: number;
  reason: string;
}

export class UpgradeRejectedError extends Error {
  constructor(readonly status: number) {
    super(`WebSocket upgrade rejected with HTTP ${status}`);
  }
}

interface Waiter {
  ready: () => boolean;
  resolve: () => void;
  reject: (error: Error) => void;
  description: string;
}

/**
 * A `/live` test client. It records every message in arrival order and lets a
 * test wait on a condition over them. Waits end when the condition holds, or
 * fail at once when the socket closes first; they never poll or sleep.
 */
export class LiveClient {
  readonly messages: LiveMessage[] = [];
  readonly closed: Promise<CloseInfo>;
  private closeInfo: CloseInfo | undefined;
  private readonly waiters = new Set<Waiter>();

  private constructor(private readonly socket: WebSocket) {
    this.closed = new Promise((resolve) => {
      socket.on('close', (code, reason) => {
        this.closeInfo = { code, reason: reason.toString() };
        for (const waiter of this.waiters) {
          waiter.reject(
            new Error(
              `socket closed (${code}) before: ${waiter.description}; got ${this.describe()}`,
            ),
          );
        }
        this.waiters.clear();
        resolve(this.closeInfo);
      });
    });
    socket.on('message', (data: Buffer) => {
      this.messages.push(JSON.parse(data.toString('utf8')) as LiveMessage);
      for (const waiter of this.waiters) {
        if (waiter.ready()) {
          this.waiters.delete(waiter);
          waiter.resolve();
        }
      }
    });
  }

  static connect(url: string): Promise<LiveClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const client = new LiveClient(socket);
      socket.once('open', () => resolve(client));
      socket.once('unexpected-response', (_req, res) => {
        reject(new UpgradeRejectedError(res.statusCode ?? 0));
        res.resume();
        socket.terminate();
      });
      socket.once('error', reject);
    });
  }

  /** Waits until `ready()` holds over the messages received so far. */
  until(ready: () => boolean, description: string): Promise<void> {
    if (ready()) return Promise.resolve();
    if (this.closeInfo) {
      return Promise.reject(new Error(`socket already closed before: ${description}`));
    }
    return new Promise((resolve, reject) => {
      this.waiters.add({ ready, resolve, reject, description });
    });
  }

  async waitForMessages(count: number): Promise<LiveMessage[]> {
    await this.until(() => this.messages.length >= count, `${count} messages`);
    return this.messages.slice(0, count);
  }

  /** Waits for `count` event messages in total. */
  async waitForEvents(count: number): Promise<LiveEvent[]> {
    await this.until(() => this.events().length >= count, `${count} events`);
    return this.events().slice(0, count);
  }

  async waitForSnapshot(): Promise<LiveSnapshot> {
    await this.until(() => this.snapshots().length > 0, 'a snapshot');
    return this.snapshots()[0]!;
  }

  snapshots(): LiveSnapshot[] {
    return this.messages.flatMap((m) => (m.type === 'snapshot' ? [m.snapshot] : []));
  }

  events(): LiveEvent[] {
    return this.messages.flatMap((m) => (m.type === 'event' ? [m.event] : []));
  }

  async close(): Promise<void> {
    if (!this.closeInfo) this.socket.close();
    await this.closed;
  }

  private describe(): string {
    return `${this.messages.length} messages: ${this.messages.map((m) => (m.type === 'event' ? m.event.type : m.type)).join(', ')}`;
  }
}
