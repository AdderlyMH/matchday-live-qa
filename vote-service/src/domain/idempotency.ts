import type { StoredVote } from '../store/store';

export interface VoteFingerprint {
  poll_id: string;
  member_id: string;
  option_id: string;
}

export type IdempotencyCheck =
  | { kind: 'new' }
  /** Same key, same payload: answer with the first response, count nothing. */
  | { kind: 'replay'; vote: StoredVote }
  /** Same key, different payload: a client bug (422 idempotency_key_reuse). */
  | { kind: 'conflict'; vote: StoredVote };

/** Idempotency keys of accepted votes. A key is global, not per poll. */
export class IdempotencyStore {
  private readonly byKey = new Map<string, StoredVote>();

  check(key: string, request: VoteFingerprint): IdempotencyCheck {
    const vote = this.byKey.get(key);
    if (!vote) return { kind: 'new' };
    const same =
      vote.poll_id === request.poll_id &&
      vote.member_id === request.member_id &&
      vote.option_id === request.option_id;
    return same ? { kind: 'replay', vote } : { kind: 'conflict', vote };
  }

  remember(vote: StoredVote): void {
    this.byKey.set(vote.idempotency_key, vote);
  }

  has(key: string): boolean {
    return this.byKey.has(key);
  }

  get size(): number {
    return this.byKey.size;
  }

  clear(): void {
    this.byKey.clear();
  }
}
