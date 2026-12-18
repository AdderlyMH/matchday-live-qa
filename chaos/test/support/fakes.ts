/**
 * Fake servers for the chaos unit tests: a WebSocket server that hands each
 * connection to the test, and an HTTP server whose answers the test scripts.
 * Waits are on events (a connection, a request), never on time.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import type WebSocket from 'ws';

export interface FakeWsConnection {
  socket: WebSocket;
  /** Path and query, for example /live?since=3&run=1. */
  url: string;
}

export class FakeWsServer {
  readonly connections: FakeWsConnection[] = [];
  private readonly waiters: { count: number; resolve: () => void }[] = [];
  private onConnect: (connection: FakeWsConnection) => void = () => undefined;

  private constructor(
    private readonly wss: WebSocketServer,
    readonly url: string,
  ) {
    wss.on('connection', (socket, request) => {
      const connection = { socket, url: request.url ?? '' };
      this.connections.push(connection);
      this.onConnect(connection);
      for (const waiter of [...this.waiters]) {
        if (this.connections.length >= waiter.count) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve();
        }
      }
    });
  }

  static async start(): Promise<FakeWsServer> {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const { port } = wss.address() as AddressInfo;
    return new FakeWsServer(wss, `ws://127.0.0.1:${port}`);
  }

  /** What to do with each new connection (send a first message, close …). */
  handle(onConnect: (connection: FakeWsConnection) => void): void {
    this.onConnect = onConnect;
  }

  /** Resolves once `count` connections have been made in total. */
  connected(count: number): Promise<void> {
    if (this.connections.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ count, resolve }));
  }

  last(): FakeWsConnection {
    const connection = this.connections.at(-1);
    if (!connection) throw new Error('no connection yet');
    return connection;
  }

  async close(): Promise<void> {
    for (const { socket } of this.connections) socket.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}

export function send(socket: WebSocket, message: unknown): void {
  socket.send(typeof message === 'string' ? message : JSON.stringify(message));
}

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

export type Answer = (
  request: RecordedRequest,
  response: ServerResponse,
  raw: IncomingMessage,
) => void;

export class FakeHttpServer {
  readonly requests: RecordedRequest[] = [];
  private answers: Answer[] = [];
  private fallback: Answer = (_req, res) => {
    res.writeHead(500).end('no answer scripted');
  };

  private constructor(
    private readonly server: Server,
    readonly url: string,
  ) {}

  static async start(): Promise<FakeHttpServer> {
    const holder: { self?: FakeHttpServer } = {};
    const server = createServer((raw, response) => {
      const chunks: Buffer[] = [];
      raw.on('data', (chunk: Buffer) => chunks.push(chunk));
      raw.on('end', () => {
        const request = {
          method: raw.method ?? '',
          url: raw.url ?? '',
          headers: raw.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        holder.self?.requests.push(request);
        const answer = holder.self?.answers.shift() ?? holder.self?.fallback;
        answer?.(request, response, raw);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    holder.self = new FakeHttpServer(server, `http://127.0.0.1:${port}`);
    return holder.self;
  }

  /** Answers for the next requests, in order; after them, `always` (default 500). */
  script(...answers: Answer[]): void {
    this.answers.push(...answers);
  }

  always(answer: Answer): void {
    this.fallback = answer;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Answer {
  return (_req, res) => {
    res
      .writeHead(status, { 'content-type': 'application/json', ...headers })
      .end(body === undefined ? '' : JSON.stringify(body));
  };
}

/** Destroys the connection without an answer, like a reset. */
export const dropConnection: Answer = (_req, _res, raw) => {
  raw.socket.destroy();
};

/** Never answers: the client's timeout has to end it. */
export const hang: Answer = () => undefined;
