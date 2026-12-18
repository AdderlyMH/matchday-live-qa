/**
 * VoteProtocolClient: a PROTOCOL-LEVEL TEST CLIENT for vote-service
 * `POST /polls/:id/votes`. It is NOT the product client; it follows the
 * product rules (vote-service/README.md, R-03) and records every try:
 *
 * - One `Idempotency-Key` per vote attempt (a member's tap), made once and
 *   reused unchanged on every retry of that attempt.
 * - Retries on a network error, a timeout or a 5xx, with a doubling backoff,
 *   up to `maxTries`. Never on a 4xx: those are answers.
 * - 201 is accepted. 200 with `Idempotent-Replay: true` is the same vote,
 *   replayed. 409 `already_voted` carries the member's first option.
 *   409 `poll_closed` is not counted. Every answer body is parsed with
 *   vote-service's own strict schema; an answer that does not parse is
 *   recorded as invalid, never taken as accepted.
 *
 * Retries are the protocol under test, not a way to hide a failure: every try
 * is in the result, and the experiments report them.
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  AlreadyVotedBodySchema,
  ErrorBodySchema,
  PollClosedBodySchema,
  VoteAcceptedSchema,
} from '@matchday/vote-service/contract';
import type { z } from 'zod';

export type VoteAccepted = z.infer<typeof VoteAcceptedSchema>;

export interface VoteRequest {
  pollId: string;
  memberId: string;
  optionId: string;
}

export interface VoteTry {
  /** 1, 2, … within the attempt. */
  n: number;
  startedAtMs: number;
  ms: number;
  status: number | null;
  replay: boolean;
  /** 'timeout', 'network:<code>' or 'invalid-body'; null when an answer arrived and parsed. */
  error: string | null;
}

export type VoteOutcome =
  | { kind: 'accepted'; vote: VoteAccepted; replay: boolean }
  | { kind: 'already_voted'; optionId: string }
  | { kind: 'poll_closed' }
  /** Another 4xx: an answer, not retried. */
  | { kind: 'rejected'; status: number; error: string }
  /** Every try failed without an answer (network, timeout or 5xx). */
  | { kind: 'gave_up'; lastError: string };

export interface VoteResult {
  request: VoteRequest;
  key: string;
  outcome: VoteOutcome;
  tries: VoteTry[];
  /** From the first try's start to the final answer. */
  totalMs: number;
}

export interface VoteProtocolClientOptions {
  /** http(s) base URL, for example http://127.0.0.1:6100 (the proxy). */
  url: string;
  requestTimeoutMs: number;
  maxTries: number;
  backoff: { initialMs: number; maxMs: number };
  /** For tests: makes the attempt's key. Default: a UUID. */
  newKey?: () => string;
  fetch?: typeof fetch;
}

export interface VoteOptions {
  /** Awaited after a failed try, before the retry: lets an experiment change the fault. */
  beforeRetry?: (failed: VoteTry) => Promise<void>;
  /**
   * Continue an earlier attempt (the same tap) with its key, as a client does
   * that is still waiting for its answer. Default: a new attempt, a new key.
   */
  key?: string;
}

type Answer =
  | { done: true; outcome: VoteOutcome; status: number; replay: boolean }
  | { done: false; error: string; status: number | null };

export class VoteProtocolClient {
  private readonly fetchImpl: typeof fetch;
  private readonly newKey: () => string;
  private readonly origin = performance.now();

  constructor(private readonly options: VoteProtocolClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.newKey = options.newKey ?? randomUUID;
  }

  /** One vote attempt: one key, as many tries as it takes (up to maxTries). */
  async vote(request: VoteRequest, options: VoteOptions = {}): Promise<VoteResult> {
    const key = options.key ?? this.newKey();
    const tries: VoteTry[] = [];
    const start = performance.now();
    let lastError = 'no try made';
    for (let n = 1; n <= this.options.maxTries; n += 1) {
      const tryStart = performance.now();
      const answer = await this.send(request, key);
      const record: VoteTry = {
        n,
        startedAtMs: round(tryStart - this.origin),
        ms: round(performance.now() - tryStart),
        status: answer.status,
        replay: answer.done ? answer.replay : false,
        error: answer.done ? null : answer.error,
      };
      tries.push(record);
      if (answer.done) {
        return {
          request,
          key,
          outcome: answer.outcome,
          tries,
          totalMs: round(performance.now() - start),
        };
      }
      lastError = answer.error;
      if (n === this.options.maxTries) break;
      await options.beforeRetry?.(record);
      await pause(
        Math.min(this.options.backoff.maxMs, this.options.backoff.initialMs * 2 ** (n - 1)),
      );
    }
    return {
      request,
      key,
      outcome: { kind: 'gave_up', lastError },
      tries,
      totalMs: round(performance.now() - start),
    };
  }

  private async send(request: VoteRequest, key: string): Promise<Answer> {
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(
        `${this.options.url}/polls/${encodeURIComponent(request.pollId)}/votes`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': key },
          body: JSON.stringify({ member_id: request.memberId, option_id: request.optionId }),
          signal: AbortSignal.timeout(this.options.requestTimeoutMs),
        },
      );
      text = await response.text();
    } catch (error) {
      return { done: false, error: networkError(error), status: null };
    }
    return interpret(response.status, response.headers.get('idempotent-replay') === 'true', text);
  }
}

/** Reads one answer by the product rules. Exported for the unit tests. */
export function interpret(status: number, replayHeader: boolean, text: string): Answer {
  let body: unknown;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    return { done: false, error: 'invalid-body', status };
  }
  if (status >= 500) return { done: false, error: `http-${status}`, status };
  if (status === 201 || status === 200) {
    const vote = VoteAcceptedSchema.safeParse(body);
    if (!vote.success) return { done: false, error: 'invalid-body', status };
    // A 200 is only ever a replay; without the header it is not an answer we know.
    if (status === 200 && !replayHeader) return { done: false, error: 'invalid-body', status };
    return {
      done: true,
      outcome: { kind: 'accepted', vote: vote.data, replay: status === 200 },
      status,
      replay: status === 200,
    };
  }
  if (status === 409) {
    const already = AlreadyVotedBodySchema.safeParse(body);
    if (already.success) {
      return {
        done: true,
        outcome: { kind: 'already_voted', optionId: already.data.option_id },
        status,
        replay: false,
      };
    }
    if (PollClosedBodySchema.safeParse(body).success) {
      return { done: true, outcome: { kind: 'poll_closed' }, status, replay: false };
    }
  }
  const error = ErrorBodySchema.safeParse(body);
  if (status >= 400 && error.success) {
    return {
      done: true,
      outcome: { kind: 'rejected', status, error: error.data.error },
      status,
      replay: false,
    };
  }
  return { done: false, error: 'invalid-body', status };
}

/**
 * Classifies a fetch failure. Duck-typed on purpose: under Jest the abort's
 * DOMException comes from Node's realm, so `instanceof Error` is false there.
 */
function networkError(error: unknown): string {
  const { name, cause } = (error ?? {}) as { name?: unknown; cause?: { code?: unknown } };
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  const code =
    typeof cause?.code === 'string' ? cause.code : typeof name === 'string' ? name : 'unknown';
  return `network:${code}`;
}

function round(ms: number): number {
  return Math.round(ms * 10) / 10;
}

/** The retry backoff: client behaviour under test, not a wait in a test. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
