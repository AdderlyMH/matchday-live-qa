/**
 * Sending one member's vote on one poll (risks R-03, R-13).
 *
 * - One Idempotency-Key per member and poll, made at the first attempt and
 *   reused for every retry, so a retry after a lost answer is counted once.
 * - "Voted" only on 201, or 200 (the idempotent replay). The server's answer
 *   is authoritative; the client never guesses from its countdown.
 * - Network errors, 5xx and 409 poll_not_open (vote-service has not applied
 *   poll_open yet) are retried with backoff, up to MAX_VOTE_ATTEMPTS.
 * - Once a vote is sending or counted, no vote for another option is sent.
 *   After a failure only the same option can be sent again (same key: the
 *   first attempt may have been committed).
 */
import { parseErrorBody, parseVoteAccepted } from './messages';
import { backoffDelay } from './scheduler';
import type { Cancel, Scheduler } from './scheduler';

export const MAX_VOTE_ATTEMPTS = 5;

export interface VoteRequest {
  pollId: string;
  memberId: string;
  optionId: string;
  idempotencyKey: string;
}

export interface VoteResponse {
  status: number;
  body: unknown;
}

/** Sends one attempt. Rejects on a network error (no answer). */
export type SendVote = (request: VoteRequest) => Promise<VoteResponse>;

export type VoteStatus =
  | { kind: 'idle' }
  | { kind: 'sending'; optionId: string; attempt: number }
  | { kind: 'voted'; optionId: string }
  | { kind: 'already_voted'; optionId: string | null }
  | { kind: 'poll_closed'; optionId: string }
  | { kind: 'failed'; optionId: string };

export interface VoteFlowOptions {
  pollId: string;
  memberId: string;
  send: SendVote;
  scheduler: Scheduler;
  /** Makes an Idempotency-Key: 1-200 visible ASCII characters. */
  newKey: () => string;
  onChange?: (status: VoteStatus) => void;
}

type Outcome = { retry: true } | { retry: false; status: VoteStatus };

export class VoteFlow {
  private current: VoteStatus = { kind: 'idle' };
  private key: string | null = null;
  private enabled = true;
  private disposed = false;
  private cancelRetry: Cancel | null = null;

  constructor(private readonly options: VoteFlowOptions) {}

  get status(): VoteStatus {
    return this.current;
  }

  /** Starts sending a vote. Returns false if this vote may not be sent now. */
  vote(optionId: string): boolean {
    if (this.disposed || !this.enabled) return false;
    const status = this.current;
    if (status.kind === 'failed' && status.optionId !== optionId) return false;
    if (status.kind !== 'idle' && status.kind !== 'failed') return false;
    this.key ??= this.options.newKey();
    this.attempt(optionId, 1);
    return true;
  }

  /** Kill switch (R-06): off refuses new votes and stops a scheduled retry. */
  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled && this.cancelRetry && this.current.kind === 'sending') {
      this.cancelRetry();
      this.cancelRetry = null;
      this.set({ kind: 'failed', optionId: this.current.optionId });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancelRetry?.();
    this.cancelRetry = null;
  }

  private set(status: VoteStatus): void {
    this.current = status;
    this.options.onChange?.(status);
  }

  private attempt(optionId: string, attempt: number): void {
    this.cancelRetry = null;
    this.set({ kind: 'sending', optionId, attempt });
    const { pollId, memberId, send } = this.options;
    const request = { pollId, memberId, optionId, idempotencyKey: this.key! };
    send(request).then(
      (response) => this.settle(optionId, attempt, interpret(response, optionId)),
      () => this.settle(optionId, attempt, { retry: true }),
    );
  }

  private settle(optionId: string, attempt: number, outcome: Outcome): void {
    if (this.disposed) return;
    if (!outcome.retry) return this.set(outcome.status);
    if (attempt >= MAX_VOTE_ATTEMPTS || !this.enabled) {
      return this.set({ kind: 'failed', optionId });
    }
    this.cancelRetry = this.options.scheduler.schedule(backoffDelay(attempt - 1), () =>
      this.attempt(optionId, attempt + 1),
    );
  }
}

function interpret(response: VoteResponse, optionId: string): Outcome {
  const { status, body } = response;
  if (status === 201 || status === 200) {
    const accepted = parseVoteAccepted(body);
    return { retry: false, status: { kind: 'voted', optionId: accepted?.option_id ?? optionId } };
  }
  if (status >= 500) return { retry: true };
  const error = parseErrorBody(body);
  if (status === 409 && error?.error === 'already_voted') {
    return { retry: false, status: { kind: 'already_voted', optionId: error.option_id ?? null } };
  }
  if (status === 409 && error?.error === 'poll_closed') {
    return { retry: false, status: { kind: 'poll_closed', optionId } };
  }
  if (status === 409 && error?.error === 'poll_not_open') return { retry: true };
  return { retry: false, status: { kind: 'failed', optionId } };
}

/** The text of poll-vote-status. `label` turns an option id into its label. */
export function voteStatusText(
  status: VoteStatus,
  label: (optionId: string) => string = (id) => id,
): string {
  switch (status.kind) {
    case 'idle':
      return '';
    case 'sending':
      return 'Vote sent';
    case 'voted':
      return 'Voted';
    case 'already_voted':
      return status.optionId === null
        ? 'Already voted'
        : `Already voted: ${label(status.optionId)}`;
    case 'poll_closed':
      return 'Poll closed: vote not counted';
    case 'failed':
      return 'Could not send vote';
  }
}
