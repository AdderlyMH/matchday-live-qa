import type { LiveEvent, PollConfigWire, Snapshot } from '../../src/logic/messages';

/** Invented teams only (CLAUDE.md rule 1). */
export const HOME = { id: 'lumen-bay', name: 'Lumen Bay Lanterns', short_name: 'LBL' };
export const AWAY = { id: 'ironvale', name: 'Ironvale Foxes', short_name: 'IVF' };

export const POLL_1: PollConfigWire = {
  id: 'poll-1',
  question: 'Who will score next?',
  options: [
    { id: 'option-a', label: 'Lumen Bay Lanterns' },
    { id: 'option-b', label: 'Ironvale Foxes' },
    { id: 'option-c', label: 'No more goals' },
  ],
  duration_ms: 30000,
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/**
 * The VOTE-003 moment just before t+0: half time, 1-0, an ad break playing
 * since t-30000ms, no poll yet. Override any part.
 */
export function snapshot(overrides: DeepPartial<Snapshot> = {}): Snapshot {
  const base: Snapshot = {
    run: 1,
    virtual_ms: 0,
    last_seq: 0,
    match: {
      home: HOME,
      away: AWAY,
      score: { home: 1, away: 0 },
      period: 'half_time',
      match_clock_ms: 2_700_000,
    },
    ad_break: { active: true, started_at_ms: -30000 },
    poll: {
      id: null,
      question: null,
      options: [],
      state: 'none',
      opened_at_ms: null,
      closes_at_ms: null,
    },
    flags: { 'polls.enabled': true },
  };
  return {
    ...base,
    ...overrides,
    match: {
      ...base.match,
      ...overrides.match,
      score: { ...base.match.score, ...overrides.match?.score },
    } as Snapshot['match'],
    ad_break: { ...base.ad_break, ...overrides.ad_break },
    poll: { ...base.poll, ...overrides.poll } as Snapshot['poll'],
    flags: { ...base.flags, ...overrides.flags } as Snapshot['flags'],
  };
}

export function eventId(seq: number): string {
  return `evt-${String(seq).padStart(4, '0')}`;
}

/** An event envelope as live-sim sends it. */
export function event(
  seq: number,
  type: string,
  payload: Record<string, unknown> = {},
  at = 0,
): LiveEvent {
  return { id: eventId(seq), seq, at, type, payload };
}

export const AD_BREAK_END = event(1, 'ad_break_end');
export const POLL_OPEN = event(2, 'poll_open', { poll_id: 'poll-1' });
export const POLL_CLOSE = event(3, 'poll_close', { poll_id: 'poll-1' }, 30000);

export const msg = {
  snapshot: (s: Snapshot = snapshot(), reset?: true) =>
    reset ? { type: 'snapshot', reset, snapshot: s } : { type: 'snapshot', snapshot: s },
  resumed: (fromSeq: number, run = 1) => ({ type: 'resumed', from_seq: fromSeq, run }),
  event: (e: LiveEvent) => ({ type: 'event', event: e }),
};

export const voteMsg = {
  tallySnapshot: (
    polls: {
      poll_id: string;
      state: string;
      counts: Record<string, number>;
      total: number;
      version: number;
    }[] = [],
  ) => ({ type: 'tally_snapshot', polls }),
  pollState: (pollId: string, state: string, version = 0) => ({
    type: 'poll_state',
    poll_id: pollId,
    state,
    version,
  }),
  tally: (pollId: string, counts: Record<string, number>, version: number, final?: true) => ({
    type: 'tally',
    poll_id: pollId,
    counts,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
    version,
    ...(final ? { final } : {}),
  }),
};
