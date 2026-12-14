import { z } from 'zod';

/** One accepted vote as it is stored (one JSON line in votes.jsonl). */
export const StoredVoteSchema = z.strictObject({
  vote_id: z.string().min(1),
  idempotency_key: z.string().min(1),
  poll_id: z.string().min(1),
  member_id: z.string().min(1),
  option_id: z.string().min(1),
  accepted_at_seq: z.int().min(0),
});
export type StoredVote = z.infer<typeof StoredVoteSchema>;

export interface LoadResult {
  votes: StoredVote[];
  /** Things a person should know about, for example a torn last line that was cut off. */
  warnings: string[];
}

/**
 * Where accepted votes live. `append` must have stored the vote when it
 * returns: a vote is counted only after it is stored.
 */
export interface VoteStore {
  readonly kind: 'memory' | 'file';
  load(): LoadResult;
  append(vote: StoredVote): void;
  clear(): void;
}
