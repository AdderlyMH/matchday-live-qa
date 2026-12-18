/**
 * The services' test control APIs, called straight (never through a proxy, so
 * a toxic never cuts the experiment's own control). Routes and bodies:
 * live-sim/README.md and vote-service/README.md.
 */
import type { LiveEvent } from '../protocol/live-protocol-client';
import type { VoteAccepted } from '../protocol/vote-protocol-client';

export interface HttpResult<T> {
  status: number;
  body: T;
}

export async function call<T = unknown>(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 15_000,
): Promise<HttpResult<T>> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T };
}

async function ok<T>(base: string, method: string, path: string, body?: unknown): Promise<T> {
  const result = await call<T>(base, method, path, body);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(
      `${method} ${base}${path} answered ${result.status}: ${JSON.stringify(result.body)}`,
    );
  }
  return result.body;
}

export interface StoredVote {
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
  options: { id: string; label: string }[];
  counts: Record<string, number>;
  total: number;
  version: number;
  applied_seq: number;
}

export class LiveSimControl {
  constructor(readonly base: string) {}

  /** Loads a scenario: a new run. Returns the run id. */
  async load(scenario: string): Promise<number> {
    const body = await ok<{ snapshot: { run: number } }>(this.base, 'POST', '/control/load', {
      scenario,
    });
    return body.snapshot.run;
  }

  async advance(ms: number): Promise<LiveEvent[]> {
    return (await ok<{ emitted: LiveEvent[] }>(this.base, 'POST', '/control/advance', { ms }))
      .emitted;
  }

  async flags(): Promise<Record<string, boolean>> {
    return ok(this.base, 'GET', '/flags');
  }

  /** Emits one flag_change event at the current virtual time. */
  async setFlag(name: string, enabled: boolean): Promise<void> {
    await ok(this.base, 'PUT', `/control/flags/${encodeURIComponent(name)}`, { enabled });
  }

  async log(): Promise<{ run: number; events: LiveEvent[] }> {
    return ok(this.base, 'GET', '/control/log');
  }

  async health(): Promise<boolean> {
    return (await call(this.base, 'GET', '/health', undefined, 2_000)).status === 200;
  }
}

export class VoteControl {
  constructor(readonly base: string) {}

  /** Waits (server side, up to 10 s) until vote-service has applied `seq` of run `minRun`. */
  async waitForSeq(seq: number, minRun: number): Promise<void> {
    const result = await call(this.base, 'POST', '/control/wait-for-seq', {
      seq,
      min_run: minRun,
      timeout_ms: 10_000,
    });
    if (result.status !== 200) {
      throw new Error(
        `vote-service did not reach seq ${seq} of run ${minRun}: ${JSON.stringify(result.body)}`,
      );
    }
  }

  async votes(): Promise<StoredVote[]> {
    return (await ok<{ votes: StoredVote[] }>(this.base, 'GET', '/control/votes')).votes;
  }

  async poll(id: string): Promise<PollView> {
    return ok(this.base, 'GET', `/polls/${encodeURIComponent(id)}`);
  }

  /** Healthy means up and connected to live-sim. */
  async health(): Promise<{ live_sim: string; applied_seq: number } | undefined> {
    const result = await call<{ status: string; live_sim: string; applied_seq: number }>(
      this.base,
      'GET',
      '/health',
      undefined,
      2_000,
    );
    return result.status === 200 && result.body.live_sim === 'connected' ? result.body : undefined;
  }
}

/** Checks a stored vote against the accepted answer a client got for it. */
export function sameVote(stored: StoredVote, accepted: VoteAccepted): boolean {
  return (
    stored.vote_id === accepted.vote_id &&
    stored.poll_id === accepted.poll_id &&
    stored.member_id === accepted.member_id &&
    stored.option_id === accepted.option_id &&
    stored.accepted_at_seq === accepted.accepted_at_seq
  );
}

/** The counts the vote log gives for a poll, one entry per option of the poll. */
export function countsFromLog(
  votes: readonly StoredVote[],
  poll: PollView,
): Record<string, number> {
  return Object.fromEntries(
    poll.options.map((o) => [
      o.id,
      votes.filter((v) => v.poll_id === poll.id && v.option_id === o.id).length,
    ]),
  );
}
