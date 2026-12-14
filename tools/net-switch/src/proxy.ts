/**
 * A TCP proxy that can be switched off, to cut the member's network without
 * touching the client (see docs/adr/0006-e2e-harness.md and
 * docs/adr/0008-android-instrumented-harness.md).
 *
 * - UP: every connection is piped to the target.
 * - DOWN: every open connection is destroyed at once (no close handshake, so a
 *   WebSocket behind it sees close 1006) and new connections are refused
 *   (accepted and destroyed straight away) until the proxy is UP again.
 */
import net from 'node:net';
import type { AddressInfo } from 'node:net';

export interface ProxyState {
  name: string;
  up: boolean;
  /** Connections open right now. */
  open: number;
  /** Connections piped to the target since start. */
  accepted: number;
  /** Connections refused while DOWN since start. */
  refused: number;
}

export class SwitchableProxy {
  private server: net.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  private isUp = true;
  private accepted = 0;
  private refused = 0;

  constructor(
    readonly name: string,
    private readonly target: { host: string; port: number },
  ) {}

  /**
   * Listens on `host` (127.0.0.1 by default) on `port` (0: a free port);
   * returns the port. Rejects if the port is taken.
   */
  async start(port = 0, host = '127.0.0.1'): Promise<number> {
    const server = net.createServer((client) => this.handle(client));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve());
    });
    return (server.address() as AddressInfo).port;
  }

  get port(): number {
    if (!this.server) throw new Error(`proxy ${this.name} is not started`);
    return (this.server.address() as AddressInfo).port;
  }

  state(): ProxyState {
    return {
      name: this.name,
      up: this.isUp,
      open: this.sockets.size / 2,
      accepted: this.accepted,
      refused: this.refused,
    };
  }

  /** Cuts every open connection and refuses new ones. */
  down(): void {
    this.isUp = false;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  up(): void {
    this.isUp = true;
  }

  async close(): Promise<void> {
    this.down();
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private handle(client: net.Socket): void {
    if (!this.isUp) {
      this.refused += 1;
      client.destroy();
      return;
    }
    this.accepted += 1;
    const upstream = net.connect(this.target.port, this.target.host);
    this.sockets.add(client);
    this.sockets.add(upstream);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      this.sockets.delete(client);
      this.sockets.delete(upstream);
    };
    client.on('error', drop);
    upstream.on('error', drop);
    client.on('close', drop);
    upstream.on('close', drop);
    client.pipe(upstream);
    upstream.pipe(client);
  }
}
