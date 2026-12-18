/**
 * Typed helpers for the live-sim and vote-service control APIs. Tests talk to
 * the services directly (not through the switchable proxies), so the network
 * switch never cuts the test's own control. The last 50 calls are kept for
 * the failure artifacts.
 */

export type Arrival = 'as_emitted' | 'reversed_within_tick';

export interface LiveEvent {
  id: string;
  seq: number;
  at: number;
  type: string;
  payload: Record<string, unknown>;
}

export interface Vote {
  vote_id: string;
  idempotency_key: string;
  poll_id: string;
  member_id: string;
  option_id: string;
  accepted_at_seq: number;
}

export interface PollView {
  id: string;
  state: 'not_open' | 'open' | 'closed';
  counts: Record<string, number>;
  total: number;
  version: number;
}

export interface ControlCall {
  at: string;
  method: string;
  url: string;
  body?: unknown;
  status: number | null;
  response: string;
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export const CALL_LOG_SIZE = 50;

export class StackClient {
  private readonly log: ControlCall[] = [];

  constructor(
    private readonly liveSimUrl: string,
    private readonly voteUrl: string,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  /** The last CALL_LOG_SIZE calls, oldest first. */
  calls(): readonly ControlCall[] {
    return [...this.log];
  }

  private async call<T>(method: string, url: string, body?: unknown): Promise<T> {
    const entry: ControlCall = {
      at: new Date().toISOString(),
      method,
      url,
      status: null,
      response: '',
    };
    if (body !== undefined) entry.body = body;
    this.log.push(entry);
    if (this.log.length > CALL_LOG_SIZE) this.log.shift();
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
    } catch (error) {
      entry.response = `network error: ${(error as Error).message}`;
      throw new Error(`${method} ${url}: ${entry.response}`, { cause: error });
    }
    const text = await response.text();
    entry.status = response.status;
    entry.response = text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
    if (!response.ok) throw new Error(`${method} ${url}: HTTP ${response.status} ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /**
   * Loads a live-sim scenario: a new run, rewound to just before t+0. Returns
   * the run id. `flags` sets initial values of flags the scenario declares,
   * with no flag_change event (a migration parity run starts with overlay.v2 on).
   */
  async load(scenario: string, flags?: Record<string, boolean>): Promise<number> {
    const body = await this.call<{ snapshot: { run: number } }>(
      'POST',
      `${this.liveSimUrl}/control/load`,
      flags === undefined ? { scenario } : { scenario, flags },
    );
    return body.snapshot.run;
  }

  /** Moves live-sim's virtual clock forward by `ms` (a delta) and returns what it emitted. */
  async advance(
    ms: number,
    arrival: Arrival = 'as_emitted',
  ): Promise<{ virtual_ms: number; emitted: LiveEvent[] }> {
    return this.call('POST', `${this.liveSimUrl}/control/advance`, { ms, arrival });
  }

  /** Waits (server side, bounded) until vote-service has applied `seq` of run `minRun` or later. */
  async waitForSeq(
    seq: number,
    minRun: number,
    timeoutMs = 10_000,
  ): Promise<{ applied_seq: number; run: number }> {
    return this.call('POST', `${this.voteUrl}/control/wait-for-seq`, {
      seq,
      min_run: minRun,
      timeout_ms: timeoutMs,
    });
  }

  async injectDisconnect(): Promise<void> {
    await this.call('POST', `${this.liveSimUrl}/control/inject/disconnect`);
  }

  async injectDuplicate(eventId: string): Promise<LiveEvent> {
    const body = await this.call<{ event: LiveEvent }>(
      'POST',
      `${this.liveSimUrl}/control/inject/duplicate`,
      {
        event_id: eventId,
      },
    );
    return body.event;
  }

  /** Changes a flag: live-sim emits a flag_change at the current virtual time. */
  async setFlag(name: string, enabled: boolean): Promise<LiveEvent> {
    const body = await this.call<{ event: LiveEvent }>(
      'PUT',
      `${this.liveSimUrl}/control/flags/${name}`,
      { enabled },
    );
    return body.event;
  }

  async failNext(
    count: number,
    mode: 'error_before_commit' | 'drop_response_after_commit',
  ): Promise<void> {
    await this.call('POST', `${this.voteUrl}/control/fail-next`, { count, mode });
  }

  async votes(): Promise<Vote[]> {
    return (await this.call<{ votes: Vote[] }>('GET', `${this.voteUrl}/control/votes`)).votes;
  }

  async poll(id: string): Promise<PollView> {
    return this.call('GET', `${this.voteUrl}/polls/${id}`);
  }
}

/**
 * Tracks live-sim's virtual time for one session: scenario steps say "at
 * t+N ms" (absolute), while POST /control/advance takes a delta.
 */
export class VirtualTimeline {
  private nowMs = 0;

  get now(): number {
    return this.nowMs;
  }

  /** The delta to advance to `atMs`; time never goes back. */
  deltaTo(atMs: number): number {
    if (!Number.isInteger(atMs) || atMs < this.nowMs) {
      throw new Error(
        `cannot advance to t+${atMs}ms: the virtual clock is already at t+${this.nowMs}ms`,
      );
    }
    const delta = atMs - this.nowMs;
    this.nowMs = atMs;
    return delta;
  }
}
