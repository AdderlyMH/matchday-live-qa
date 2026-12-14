import type { PollInfo } from '../domain/poll';
import { LiveSimPollConfigSchema } from '../messages';
import type { PollState } from '../messages';

export class LiveSimUnavailableError extends Error {
  constructor(reason: string) {
    super(`live-sim is unavailable: ${reason}`);
    this.name = 'LiveSimUnavailableError';
  }
}

/** A poll as live-sim reports it: configuration plus its state in live-sim's current run. */
export type LivePoll = PollInfo & {
  run: number;
  state: PollState;
  /** seq of its poll_open / poll_close in that run, null if not emitted yet. */
  opened_seq: number | null;
  closed_seq: number | null;
};

/** Where poll configuration and state come from: live-sim's `GET /polls/:id`. */
export interface PollConfigSource {
  /** The poll, or undefined if live-sim does not know it. Throws LiveSimUnavailableError. */
  pollConfig(id: string): Promise<LivePoll | undefined>;
}

export class HttpPollConfigSource implements PollConfigSource {
  constructor(
    private readonly liveSimUrl: string,
    private readonly timeoutMs = 2000,
  ) {}

  async pollConfig(id: string): Promise<LivePoll | undefined> {
    let response: Response;
    try {
      response = await fetch(`${this.liveSimUrl}/polls/${encodeURIComponent(id)}`, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new LiveSimUnavailableError(error instanceof Error ? error.message : String(error));
    }
    if (response.status === 404) return undefined;
    if (!response.ok)
      throw new LiveSimUnavailableError(`GET /polls/${id} answered ${response.status}`);
    const parsed = LiveSimPollConfigSchema.safeParse(await response.json());
    if (!parsed.success)
      throw new LiveSimUnavailableError(`GET /polls/${id} sent an unexpected body`);
    const { question, options, run, state, opened_seq, closed_seq } = parsed.data;
    return {
      id: parsed.data.id,
      question,
      options: options.map((o) => ({ id: o.id, label: o.label })),
      run,
      state,
      opened_seq,
      closed_seq,
    };
  }
}
