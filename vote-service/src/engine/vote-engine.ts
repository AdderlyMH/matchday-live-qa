import type { VoteLedger } from '../domain/ledger';
import type { Tally } from '../domain/ledger';
import { PollRegistry } from '../domain/poll';
import type { Poll } from '../domain/poll';
import type { LinkHandler, LiveSimEvent, LiveSimSnapshot } from '../link/live-sim-link';
import { LiveSimUnavailableError } from '../link/poll-config-source';
import type { PollConfigSource } from '../link/poll-config-source';
import type { ErrorBody, PollState, PollView, VoteRequest } from '../messages';
import type { StoredVote } from '../store/store';

export const FAIL_MODES = ['error_before_commit', 'drop_response_after_commit'] as const;
export type FailMode = (typeof FAIL_MODES)[number];

/** Who hears about poll and tally changes (the tally hub). */
export interface TallyNotifier {
  pollState(pollId: string): void;
  pollClosed(pollId: string): void;
  voteAccepted(pollId: string): void;
  newRun(): void;
}

export type VoteOutcome =
  /** 201. `dropResponse`: an injected lost acknowledgement (R-03). */
  | { kind: 'accepted'; vote: StoredVote; dropResponse: boolean }
  /** 200 with `Idempotent-Replay: true`. */
  | { kind: 'replay'; vote: StoredVote }
  | { kind: 'rejected'; status: number; body: ErrorBody };

const silentNotifier: TallyNotifier = {
  pollState: () => undefined,
  pollClosed: () => undefined,
  voteAccepted: () => undefined,
  newRun: () => undefined,
};

function reject(status: number, body: ErrorBody): VoteOutcome {
  return { kind: 'rejected', status, body };
}

/**
 * The vote-service core. It follows live-sim (as the link's handler) to know
 * which polls are open, and decides every vote.
 *
 * The voting rule (R-13): a vote is accepted if the poll is open at the moment
 * vote-service commits it, that is, vote-service has not yet applied that
 * poll's `poll_close`. The response is authoritative: 201 means counted.
 * Everything from the final idempotency check to the commit runs in one
 * synchronous step, so concurrent requests cannot both pass a check.
 */
export class VoteEngine implements LinkHandler {
  readonly registry = new PollRegistry();
  /** Highest live-sim seq applied (mirrors the link). */
  appliedSeq = 0;
  /** live-sim run being followed (from its snapshot); 0 until the first sync. */
  liveRun = 0;
  private notifier: TallyNotifier = silentNotifier;
  private failNext: { mode: FailMode; remaining: number } | undefined;
  private readonly appliedListeners = new Set<(seq: number) => void>();

  constructor(
    private readonly ledger: VoteLedger,
    private readonly configs: PollConfigSource,
  ) {}

  attach(notifier: TallyNotifier): void {
    this.notifier = notifier;
  }

  /** Called after each live-sim event is applied (tests use it to check order). */
  onApplied(listener: (seq: number) => void): () => void {
    this.appliedListeners.add(listener);
    return () => this.appliedListeners.delete(listener);
  }

  // ------------------------------------------------------------ following live-sim

  onNewRun(): void {
    this.registry.clear();
    this.ledger.clear();
    this.appliedSeq = 0;
    this.liveRun = 0;
    // An injected failure belongs to the run it was armed in: a test that
    // failed before its vote must not leave it for the next test's run.
    this.failNext = undefined;
    this.notifier.newRun();
  }

  onSnapshot(snapshot: LiveSimSnapshot): void {
    this.appliedSeq = snapshot.last_seq;
    this.liveRun = snapshot.run;
    const { poll } = snapshot;
    if (poll.id === null) return;
    const known = this.registry.ensure({
      id: poll.id,
      question: poll.question ?? '',
      options: poll.options,
    });
    if (poll.state === 'open' && known.open()) this.notifier.pollState(known.id);
    if (poll.state === 'closed' && known.close()) this.notifier.pollClosed(known.id);
  }

  async onEvent(event: LiveSimEvent): Promise<void> {
    const pollId = typeof event.payload.poll_id === 'string' ? event.payload.poll_id : undefined;
    if (pollId && (event.type === 'poll_open' || event.type === 'poll_close')) {
      // Throws if live-sim is unavailable: the link then reconnects and retries this event.
      const poll = this.registry.get(pollId) ?? (await this.lookup(pollId));
      if (poll && event.type === 'poll_open' && poll.open()) this.notifier.pollState(poll.id);
      if (poll && event.type === 'poll_close' && poll.close()) this.notifier.pollClosed(poll.id);
    }
    this.appliedSeq = event.seq;
    for (const listener of this.appliedListeners) listener(event.seq);
  }

  // ------------------------------------------------------------ voting

  async vote(pollId: string, key: string, request: VoteRequest): Promise<VoteOutcome> {
    const fingerprint = { poll_id: pollId, ...request };
    const early = this.idempotent(key, fingerprint);
    if (early) return early;
    if (this.consumeFailure('error_before_commit')) {
      return reject(503, { error: 'injected_failure' });
    }

    let poll = this.registry.get(pollId);
    if (!poll) {
      try {
        poll = await this.lookup(pollId);
      } catch (error) {
        if (error instanceof LiveSimUnavailableError)
          return reject(503, { error: 'live_sim_unavailable' });
        throw error;
      }
      if (!poll) return reject(404, { error: 'unknown_poll' });
    }

    // ---- synchronous from here to the commit ----
    const again = this.idempotent(key, fingerprint);
    if (again) return again;
    if (poll.state === 'not_open') return reject(409, { error: 'poll_not_open' });
    if (poll.state === 'closed') return reject(409, { error: 'poll_closed' });
    if (!poll.hasOption(request.option_id)) {
      return reject(422, {
        error: 'unknown_option',
        details: { option_id: request.option_id, options: poll.optionIds() },
      });
    }
    const earlier = this.ledger.voteOf(pollId, request.member_id);
    if (earlier) return reject(409, { error: 'already_voted', option_id: earlier.option_id });

    const vote = this.ledger.commit({
      idempotency_key: key,
      ...fingerprint,
      accepted_at_seq: this.appliedSeq,
    });
    this.notifier.voteAccepted(pollId);
    return {
      kind: 'accepted',
      vote,
      dropResponse: this.consumeFailure('drop_response_after_commit'),
    };
  }

  /** The poll as `GET /polls/:id` shows it; undefined if live-sim does not know it. Throws LiveSimUnavailableError. */
  async pollView(pollId: string): Promise<PollView | undefined> {
    const poll = this.registry.get(pollId) ?? (await this.lookup(pollId));
    if (!poll) return undefined;
    return {
      id: poll.id,
      state: poll.state,
      question: poll.info.question,
      options: poll.info.options.map((o) => ({ ...o })),
      ...this.tallyOf(poll),
      applied_seq: this.appliedSeq,
    };
  }

  votes(): readonly StoredVote[] {
    return this.ledger.votes();
  }

  setFailNext(count: number, mode: FailMode): void {
    this.failNext = { mode, remaining: count };
  }

  // ------------------------------------------------------------ TallySource

  pollIds(): string[] {
    return this.registry.all().map((p) => p.id);
  }

  state(pollId: string): PollState {
    return this.registry.get(pollId)?.state ?? 'not_open';
  }

  tally(pollId: string): Tally {
    const poll = this.registry.get(pollId);
    return poll ? this.tallyOf(poll) : this.ledger.tally(pollId, []);
  }

  // ------------------------------------------------------------ internals

  private tallyOf(poll: Poll): Tally {
    return this.ledger.tally(poll.id, poll.optionIds());
  }

  /**
   * Learns about a poll vote-service has not seen (after a restart, a late
   * start, or a vote before poll_open). The state comes from live-sim, but only
   * as far as vote-service has applied: a poll_close live-sim has emitted but
   * vote-service has not applied yet does not close it here (R-13). A poll from
   * another live-sim run means vote-service is about to resync: unavailable.
   */
  private async lookup(pollId: string): Promise<Poll | undefined> {
    const live = await this.configs.pollConfig(pollId);
    if (!live) return undefined;
    if (this.liveRun !== 0 && live.run !== this.liveRun) {
      throw new LiveSimUnavailableError(
        `live-sim is on run ${live.run}, vote-service follows run ${this.liveRun}`,
      );
    }
    const poll = this.registry.ensure(live);
    if (live.closed_seq !== null && live.closed_seq <= this.appliedSeq) poll.close();
    else if (live.opened_seq !== null && live.opened_seq <= this.appliedSeq) poll.open();
    return poll;
  }

  private idempotent(
    key: string,
    fingerprint: VoteRequest & { poll_id: string },
  ): VoteOutcome | undefined {
    const check = this.ledger.check(key, fingerprint);
    if (check.kind === 'replay') return { kind: 'replay', vote: check.vote };
    if (check.kind === 'conflict') return reject(422, { error: 'idempotency_key_reuse' });
    return undefined;
  }

  private consumeFailure(mode: FailMode): boolean {
    if (this.failNext?.mode !== mode || this.failNext.remaining <= 0) return false;
    this.failNext.remaining -= 1;
    return true;
  }
}
