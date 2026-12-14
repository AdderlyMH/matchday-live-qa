import type { StoredVote, VoteStore } from '../store/store';
import { IdempotencyStore } from './idempotency';
import type { IdempotencyCheck, VoteFingerprint } from './idempotency';

export interface Tally {
  counts: Record<string, number>;
  total: number;
  /** Number of accepted votes for the poll; only ever goes up within a run. */
  version: number;
}

export type CommitInput = Omit<StoredVote, 'vote_id'>;

/**
 * Accepted votes, the tally per poll, and idempotency keys. It enforces the
 * two invariants that make retries safe: one vote per member per poll, and
 * one vote per idempotency key. A vote is written to the store before it is
 * counted, so a failed write counts nothing.
 */
export class VoteLedger {
  private readonly idempotency = new IdempotencyStore();
  private list: StoredVote[] = [];
  private readonly byMember = new Map<string, StoredVote>();
  private readonly counts = new Map<string, Map<string, number>>();
  private lastNumber = 0;

  constructor(private readonly store: VoteStore) {}

  /** Rebuilds from the store. Returns warnings (skipped duplicates, torn lines). */
  load(): string[] {
    this.reset();
    const { votes, warnings } = this.store.load();
    const skipped: string[] = [];
    for (const vote of votes) {
      if (this.idempotency.has(vote.idempotency_key)) {
        skipped.push(
          `skipped ${vote.vote_id}: idempotency key ${vote.idempotency_key} already used`,
        );
      } else if (this.voteOf(vote.poll_id, vote.member_id)) {
        skipped.push(`skipped ${vote.vote_id}: ${vote.member_id} already voted in ${vote.poll_id}`);
      } else {
        this.index(vote);
      }
      this.lastNumber = Math.max(this.lastNumber, numberOf(vote.vote_id));
    }
    return [...warnings, ...skipped];
  }

  check(key: string, request: VoteFingerprint): IdempotencyCheck {
    return this.idempotency.check(key, request);
  }

  voteOf(pollId: string, memberId: string): StoredVote | undefined {
    return this.byMember.get(memberKey(pollId, memberId));
  }

  commit(input: CommitInput): StoredVote {
    if (this.idempotency.has(input.idempotency_key)) {
      throw new Error(`idempotency key ${input.idempotency_key} is already used`);
    }
    if (this.voteOf(input.poll_id, input.member_id)) {
      throw new Error(`${input.member_id} already voted in ${input.poll_id}`);
    }
    const vote: StoredVote = { vote_id: voteId(this.lastNumber + 1), ...input };
    this.store.append(vote);
    this.lastNumber += 1;
    this.index(vote);
    return vote;
  }

  tally(pollId: string, optionIds: readonly string[]): Tally {
    const byOption = this.counts.get(pollId);
    const counts = Object.fromEntries(optionIds.map((id) => [id, byOption?.get(id) ?? 0]));
    let total = 0;
    for (const n of byOption?.values() ?? []) total += n;
    return { counts, total, version: total };
  }

  votes(): readonly StoredVote[] {
    return this.list;
  }

  clear(): void {
    this.store.clear();
    this.reset();
  }

  private index(vote: StoredVote): void {
    this.list.push(vote);
    this.idempotency.remember(vote);
    this.byMember.set(memberKey(vote.poll_id, vote.member_id), vote);
    let byOption = this.counts.get(vote.poll_id);
    if (!byOption) {
      byOption = new Map();
      this.counts.set(vote.poll_id, byOption);
    }
    byOption.set(vote.option_id, (byOption.get(vote.option_id) ?? 0) + 1);
  }

  private reset(): void {
    this.list = [];
    this.idempotency.clear();
    this.byMember.clear();
    this.counts.clear();
    this.lastNumber = 0;
  }
}

function memberKey(pollId: string, memberId: string): string {
  return JSON.stringify([pollId, memberId]);
}

function voteId(n: number): string {
  return `vote-${String(n).padStart(6, '0')}`;
}

function numberOf(id: string): number {
  const match = /^vote-(\d+)$/.exec(id);
  return match ? Number(match[1]) : 0;
}
