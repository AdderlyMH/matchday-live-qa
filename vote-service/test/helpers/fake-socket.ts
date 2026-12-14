import type { LinkSocket, SocketFactory } from '../../src/link/live-sim-link';

/** A live-sim socket the test drives by hand: open it, push messages, drop it. */
export class FakeSocket implements LinkSocket {
  private openListener: () => void = () => undefined;
  private messageListener: (text: string) => void = () => undefined;
  private closeListener: (code: number) => void = () => undefined;
  closedByClient = false;
  terminated = false;
  private done = false;

  constructor(readonly url: string) {}

  onOpen(listener: () => void): void {
    this.openListener = listener;
  }

  onMessage(listener: (text: string) => void): void {
    this.messageListener = listener;
  }

  onClose(listener: (code: number) => void): void {
    this.closeListener = listener;
  }

  close(): void {
    this.closedByClient = true;
    this.drop(1000);
  }

  terminate(): void {
    this.terminated = true;
    this.drop(1006);
  }

  // ---- driven by the test ----

  open(): void {
    this.openListener();
  }

  send(message: unknown): void {
    this.messageListener(typeof message === 'string' ? message : JSON.stringify(message));
  }

  drop(code = 1006): void {
    if (this.done) return;
    this.done = true;
    this.closeListener(code);
  }
}

export function fakeSocketFactory(): { factory: SocketFactory; sockets: FakeSocket[] } {
  const sockets: FakeSocket[] = [];
  return {
    sockets,
    factory: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
  };
}
