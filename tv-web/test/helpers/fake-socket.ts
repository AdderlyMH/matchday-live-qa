import type { ClientSocket, SocketFactory } from '../../src/logic/socket';

/** A socket the test drives by hand: open it, push messages, drop it. */
export class FakeSocket implements ClientSocket {
  private openListener: () => void = () => undefined;
  private messageListener: (data: unknown) => void = () => undefined;
  private closeListener: (code: number) => void = () => undefined;
  closedByClient = false;
  private done = false;

  constructor(readonly url: string) {}

  onOpen(listener: () => void): void {
    this.openListener = listener;
  }

  onMessage(listener: (data: unknown) => void): void {
    this.messageListener = listener;
  }

  onClose(listener: (code: number) => void): void {
    this.closeListener = listener;
  }

  close(): void {
    this.closedByClient = true;
    this.drop(1000);
  }

  // ---- driven by the test ----

  get isClosed(): boolean {
    return this.done;
  }

  /** The query string the client connected with, as an object. */
  get query(): Record<string, string> {
    return Object.fromEntries(new URL(this.url).searchParams);
  }

  open(): void {
    this.openListener();
  }

  /** Delivers one message: objects are sent as JSON text, strings as they are. */
  send(message: unknown): void {
    if (this.done) throw new Error(`FakeSocket ${this.url}: send after close`);
    this.messageListener(typeof message === 'string' ? message : JSON.stringify(message));
  }

  drop(code = 1006): void {
    if (this.done) return;
    this.done = true;
    this.closeListener(code);
  }
}

export interface FakeSockets {
  factory: SocketFactory;
  sockets: FakeSocket[];
  /** The newest socket; throws if none was made. */
  last(): FakeSocket;
  /** Resolves when at least `count` sockets have been made (a condition, not a timer). */
  whenCount(count: number): Promise<FakeSocket>;
}

export function fakeSockets(): FakeSockets {
  const sockets: FakeSocket[] = [];
  let waiters: { count: number; resolve: (s: FakeSocket) => void }[] = [];
  return {
    sockets,
    factory: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      const ready = waiters.filter((w) => sockets.length >= w.count);
      waiters = waiters.filter((w) => sockets.length < w.count);
      for (const w of ready) w.resolve(socket);
      return socket;
    },
    last() {
      const socket = sockets.at(-1);
      if (!socket) throw new Error('no socket made yet');
      return socket;
    },
    whenCount(count) {
      if (sockets.length >= count) return Promise.resolve(sockets[count - 1]!);
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
  };
}
