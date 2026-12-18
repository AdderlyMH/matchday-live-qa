import { createLiveSim, DEFAULT_SCENARIOS_DIR } from '@matchday/live-sim';
import type { LiveSim } from '@matchday/live-sim';
import type { VoteConfig } from '../../src/config';
import { createVoteService } from '../../src/create';
import type { VoteServiceApp } from '../../src/create';
import type { PollView, VoteServiceMessage } from '../../src/messages';
import { FakeScheduler } from './fake-scheduler';
import { MessageClient } from './message-client';

export const VOTE_003 = 'vote-003-poll-on-ad-break-end';
export const FULL_MATCH = 'full-match-demo';

export interface HttpResult<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
}

export async function request<T = unknown>(
  baseUrl: string,
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<HttpResult<T>> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: (text ? JSON.parse(text) : undefined) as T,
  };
}

function address(app: { server: { address(): unknown } }): number {
  const a = app.server.address() as { port: number } | null;
  if (!a) throw new Error('server is not listening');
  return a.port;
}

export interface LiveSimHandle {
  url: string;
  sim: LiveSim;
  post<T = unknown>(path: string, body?: unknown): Promise<HttpResult<T>>;
  /** Loads a scenario (a new live-sim run) and returns the new run id. */
  load(scenario: string): Promise<number>;
  close(): Promise<void>;
}

/**
 * A real live-sim (control API on, manual clock) on a random port. Its run
 * clock reads 0, so runs count 1, 2, 3 … and tests can name them; the product
 * default (wall-clock ms) is tested in test/component/live-sim-restart.test.ts.
 */
export async function startLiveSim(
  scenario = VOTE_003,
  scenariosDir = DEFAULT_SCENARIOS_DIR,
): Promise<LiveSimHandle> {
  const sim = await createLiveSim(
    {
      control: true,
      clock: 'manual',
      rate: 1,
      scenario,
      scenariosDir,
    },
    { runClock: () => 0 },
  );
  await sim.app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${address(sim.app)}`;
  return {
    url,
    sim,
    post: (path, body) => request(url, 'POST', path, { body }),
    async load(name) {
      const response = await request<{ snapshot: { run: number } }>(url, 'POST', '/control/load', {
        body: { scenario: name },
      });
      if (response.status !== 200) throw new Error(`load ${name}: ${response.status}`);
      return response.body.snapshot.run;
    },
    close: () => sim.app.close(),
  };
}

export interface VoteHandle {
  url: string;
  service: VoteServiceApp;
  scheduler: FakeScheduler;
  get<T = unknown>(path: string): Promise<HttpResult<T>>;
  post<T = unknown>(path: string, body?: unknown): Promise<HttpResult<T>>;
  vote<T = unknown>(
    pollId: string,
    member: string,
    option: string,
    key?: string | null,
  ): Promise<HttpResult<T>>;
  poll(pollId: string): Promise<PollView>;
  /** Waits (on a condition, server side) until applied_seq >= seq in run >= minRun. */
  waitForSeq(seq: number, minRun?: number): Promise<void>;
  /** After live-sim starts run `run` (load/reset): let the link reconnect, then wait for the sync. */
  resyncAfterNewRun(run: number): Promise<void>;
  tallyClient(): Promise<MessageClient<VoteServiceMessage>>;
  close(): Promise<void>;
}

/** A real vote-service on a random port, following `liveSimUrl`, with a fake reconnect scheduler. */
export async function startVoteService(
  liveSimUrl: string,
  overrides: Partial<VoteConfig> = {},
): Promise<VoteHandle> {
  const scheduler = new FakeScheduler();
  const service = await createVoteService(
    {
      port: 0,
      host: '127.0.0.1',
      liveSimUrl,
      control: true,
      store: 'memory',
      dataDir: undefined,
      ...overrides,
    },
    { scheduler },
  );
  await service.app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${address(service.app)}`;
  service.link.start();
  const clients: MessageClient<VoteServiceMessage>[] = [];

  const handle: VoteHandle = {
    url,
    service,
    scheduler,
    get: (path) => request(url, 'GET', path),
    post: (path, body) => request(url, 'POST', path, { body }),
    vote: (pollId, member, option, key) =>
      request(url, 'POST', `/polls/${pollId}/votes`, {
        body: { member_id: member, option_id: option },
        headers: key === null ? {} : { 'idempotency-key': key ?? `key-${pollId}-${member}` },
      }),
    async poll(pollId) {
      const response = await request<PollView>(url, 'GET', `/polls/${pollId}`);
      if (response.status !== 200) throw new Error(`GET /polls/${pollId}: ${response.status}`);
      return response.body;
    },
    async waitForSeq(seq, minRun = 0) {
      const response = await request(url, 'POST', '/control/wait-for-seq', {
        body: { seq, min_run: minRun, timeout_ms: 5000 },
      });
      if (response.status !== 200) {
        throw new Error(`wait-for-seq ${seq} (run ${minRun}): ${JSON.stringify(response.body)}`);
      }
    },
    async resyncAfterNewRun(run) {
      await scheduler.whenScheduled(); // the 4001 close has been handled
      scheduler.runNext();
      await handle.waitForSeq(0, run);
    },
    async tallyClient() {
      const client = await MessageClient.connect<VoteServiceMessage>(
        `${url.replace('http', 'ws')}/live`,
      );
      clients.push(client);
      return client;
    },
    async close() {
      await Promise.all(clients.map((c) => c.close()));
      await service.app.close();
    },
  };
  await handle.waitForSeq(0);
  return handle;
}
