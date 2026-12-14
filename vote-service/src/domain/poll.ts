import type { PollState } from '../messages';

export interface PollInfo {
  id: string;
  question: string;
  options: { id: string; label: string }[];
}

/**
 * One poll's lifecycle: not_open -> open -> closed. Transitions only move
 * forward, so a duplicate poll_open or a late re-delivery can never reopen a
 * closed poll (risk R-04). A poll first seen closed (from a snapshot) may go
 * straight from not_open to closed.
 */
export class Poll {
  private current: PollState = 'not_open';

  constructor(readonly info: PollInfo) {}

  get id(): string {
    return this.info.id;
  }

  get state(): PollState {
    return this.current;
  }

  /** Returns true if the state changed. */
  open(): boolean {
    if (this.current !== 'not_open') return false;
    this.current = 'open';
    return true;
  }

  /** Returns true if the state changed. */
  close(): boolean {
    if (this.current === 'closed') return false;
    this.current = 'closed';
    return true;
  }

  hasOption(optionId: string): boolean {
    return this.info.options.some((o) => o.id === optionId);
  }

  optionIds(): string[] {
    return this.info.options.map((o) => o.id);
  }
}

/** Polls vote-service knows in the current run, by id. */
export class PollRegistry {
  private readonly polls = new Map<string, Poll>();

  get(id: string): Poll | undefined {
    return this.polls.get(id);
  }

  /** Returns the poll with this id, creating it (not_open) on first sight. */
  ensure(info: PollInfo): Poll {
    let poll = this.polls.get(info.id);
    if (!poll) {
      poll = new Poll({
        id: info.id,
        question: info.question,
        options: info.options.map((o) => ({ ...o })),
      });
      this.polls.set(info.id, poll);
    }
    return poll;
  }

  all(): Poll[] {
    return [...this.polls.values()];
  }

  clear(): void {
    this.polls.clear();
  }
}
