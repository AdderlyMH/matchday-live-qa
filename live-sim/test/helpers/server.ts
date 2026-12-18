import type { TimeSource } from '../../src/clock/clock';
import type { Config } from '../../src/config';
import { DEFAULT_SCENARIOS_DIR } from '../../src/config';
import type { MatchEngine, RunClock } from '../../src/engine/engine';
import { createLiveSim } from '../../src/server/create';
import { LiveClient } from './live-client';

export const VOTE_003 = 'vote-003-poll-on-ad-break-end';
export const FULL_MATCH = 'full-match-demo';

export interface HttpResult<T = unknown> {
  status: number;
  body: T;
}

export interface TestServer {
  baseUrl: string;
  engine: MatchEngine;
  get<T = unknown>(path: string): Promise<HttpResult<T>>;
  post<T = unknown>(path: string, body?: unknown): Promise<HttpResult<T>>;
  put<T = unknown>(path: string, body?: unknown): Promise<HttpResult<T>>;
  /** Sends a raw body string with a JSON content type. */
  raw<T = unknown>(method: string, path: string, body: string): Promise<HttpResult<T>>;
  connect(query?: string): Promise<LiveClient>;
  close(): Promise<void>;
}

export interface StartOptions extends Partial<Omit<Config, 'port' | 'host'>> {
  timeSource?: TimeSource;
  /**
   * Run ids. Default here: a clock that reads 0, so runs count 1, 2, 3 … and
   * tests can name them. The product default (wall-clock ms) is tested in
   * test/component/restart.test.ts and test/unit/engine.test.ts.
   */
  runClock?: RunClock;
}

/** Starts a real live-sim in-process on a random free port (127.0.0.1:0). */
export async function startServer(options: StartOptions = {}): Promise<TestServer> {
  const { timeSource, runClock = () => 0, ...overrides } = options;
  const config: Omit<Config, 'port' | 'host'> = {
    control: true,
    clock: 'manual',
    rate: 1,
    scenario: VOTE_003,
    scenariosDir: DEFAULT_SCENARIOS_DIR,
    ...overrides,
  };
  const { app, engine } = await createLiveSim(config, {
    runClock,
    ...(timeSource ? { timeSource } : {}),
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('no TCP address');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const clients: LiveClient[] = [];

  async function request<T>(method: string, path: string, body?: string): Promise<HttpResult<T>> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      ...(body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T };
  }

  return {
    baseUrl,
    engine,
    get: (path) => request('GET', path),
    post: (path, body) =>
      request('POST', path, body === undefined ? undefined : JSON.stringify(body)),
    put: (path, body) =>
      request('PUT', path, body === undefined ? undefined : JSON.stringify(body)),
    raw: (method, path, body) => request(method, path, body),
    async connect(query = '') {
      const client = await LiveClient.connect(`ws://127.0.0.1:${address.port}/live${query}`);
      clients.push(client);
      return client;
    },
    async close() {
      await Promise.all(clients.map((c) => c.close()));
      await app.close();
    },
  };
}
