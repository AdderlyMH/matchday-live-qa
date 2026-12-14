import WebSocket from 'ws';

interface Waiter {
  ready: () => boolean;
  resolve: () => void;
  reject: (error: Error) => void;
  description: string;
}

/**
 * A WebSocket test client that records every JSON message and lets a test
 * wait on a condition over them. A wait fails at once if the socket closes
 * first; nothing polls or sleeps.
 */
export class MessageClient<T> {
  readonly messages: T[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  private isClosed = false;
  private readonly waiters = new Set<Waiter>();

  private constructor(private readonly socket: WebSocket) {
    this.closed = new Promise((resolve) => {
      socket.on('close', (code, reason) => {
        this.isClosed = true;
        for (const waiter of this.waiters) {
          waiter.reject(new Error(`socket closed (${code}) before: ${waiter.description}`));
        }
        this.waiters.clear();
        resolve({ code, reason: reason.toString() });
      });
    });
    socket.on('message', (data: Buffer) => {
      this.messages.push(JSON.parse(data.toString('utf8')) as T);
      for (const waiter of [...this.waiters]) {
        if (waiter.ready()) {
          this.waiters.delete(waiter);
          waiter.resolve();
        }
      }
    });
  }

  static connect<T>(url: string): Promise<MessageClient<T>> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const client = new MessageClient<T>(socket);
      socket.once('open', () => resolve(client));
      socket.once('error', reject);
    });
  }

  until(ready: () => boolean, description: string): Promise<void> {
    if (ready()) return Promise.resolve();
    if (this.isClosed)
      return Promise.reject(new Error(`socket already closed before: ${description}`));
    return new Promise((resolve, reject) => {
      this.waiters.add({ ready, resolve, reject, description });
    });
  }

  /** Waits for the first message matching `match` and returns it. */
  async waitFor<U extends T>(match: (m: T) => m is U, description: string): Promise<U>;
  async waitFor(match: (m: T) => boolean, description: string): Promise<T>;
  async waitFor(match: (m: T) => boolean, description: string): Promise<T> {
    await this.until(() => this.messages.some(match), description);
    return this.messages.find(match)!;
  }

  async close(): Promise<void> {
    if (!this.isClosed) this.socket.close();
    await this.closed;
  }
}
