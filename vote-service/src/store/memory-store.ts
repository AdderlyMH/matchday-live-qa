import type { LoadResult, StoredVote, VoteStore } from './store';

/** Keeps votes in memory only: a restart loses them. The default, and what tests use. */
export class MemoryVoteStore implements VoteStore {
  readonly kind = 'memory' as const;
  private votes: StoredVote[];

  constructor(initial: StoredVote[] = []) {
    this.votes = [...initial];
  }

  load(): LoadResult {
    return { votes: [...this.votes], warnings: [] };
  }

  append(vote: StoredVote): void {
    this.votes.push(vote);
  }

  clear(): void {
    this.votes = [];
  }
}
