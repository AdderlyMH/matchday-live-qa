import type { LiveEvent } from './events';
import { setFlag } from '../flags/flag-store';
import type { Flags } from '../flags/flag-store';

export const PERIODS = [
  'pre_match',
  'first_half',
  'half_time',
  'second_half',
  'full_time',
] as const;
export type Period = (typeof PERIODS)[number];

/** The current poll's state in a snapshot (`none`: no poll yet in this run). */
export const SNAPSHOT_POLL_STATES = ['none', 'open', 'closed'] as const;
export type SnapshotPollState = (typeof SNAPSHOT_POLL_STATES)[number];

export interface TeamInfo {
  id: string;
  name: string;
  short_name: string;
}

export interface PollOption {
  id: string;
  label: string;
}

export interface PollDefinition {
  id: string;
  question: string;
  options: PollOption[];
  duration_ms: number;
}

/**
 * What a client needs to draw the screen at `virtual_ms`. It is always the fold
 * of the initial state and every event emitted so far (`last_seq` of them),
 * projected to the current virtual time. Vote counts are not here: they
 * belong to vote-service.
 */
export interface Snapshot {
  virtual_ms: number;
  last_seq: number;
  match: {
    home: TeamInfo;
    away: TeamInfo;
    score: { home: number; away: number };
    period: Period;
    match_clock_ms: number;
  };
  ad_break: { active: boolean; started_at_ms: number | null };
  poll: {
    id: string | null;
    question: string | null;
    options: PollOption[];
    state: SnapshotPollState;
    opened_at_ms: number | null;
    closes_at_ms: number | null;
  };
  flags: Flags;
}

/** Configuration the reducer needs but that is not itself state. */
export interface MatchConfig {
  polls: readonly PollDefinition[];
}

export interface InitialConditions {
  home: TeamInfo;
  away: TeamInfo;
  flags: Flags;
  ad_break?: { active: boolean; started_at_ms: number | null } | undefined;
  match?:
    | {
        period?: Period | undefined;
        score?: { home: number; away: number } | undefined;
        match_clock_ms?: number | undefined;
      }
    | undefined;
}

/** The state that holds just before t+0, before any event is emitted. */
export function initialState(init: InitialConditions): Snapshot {
  return {
    virtual_ms: 0,
    last_seq: 0,
    match: {
      home: { ...init.home },
      away: { ...init.away },
      score: { ...(init.match?.score ?? { home: 0, away: 0 }) },
      period: init.match?.period ?? 'pre_match',
      match_clock_ms: init.match?.match_clock_ms ?? 0,
    },
    ad_break: init.ad_break ? { ...init.ad_break } : { active: false, started_at_ms: null },
    poll: emptyPoll(),
    flags: { ...init.flags },
  };
}

function emptyPoll(): Snapshot['poll'] {
  return {
    id: null,
    question: null,
    options: [],
    state: 'none',
    opened_at_ms: null,
    closes_at_ms: null,
  };
}

/** The match clock runs only while the ball is in play. */
export function isMatchClockRunning(period: Period): boolean {
  return period === 'first_half' || period === 'second_half';
}

/** Moves the match clock to `virtualMs` without applying any event. */
function advanceTo(state: Snapshot, virtualMs: number): Snapshot {
  const elapsed = Math.max(0, virtualMs - state.virtual_ms);
  const running = isMatchClockRunning(state.match.period);
  return {
    ...state,
    virtual_ms: Math.max(state.virtual_ms, virtualMs),
    match: {
      ...state.match,
      match_clock_ms: state.match.match_clock_ms + (running ? elapsed : 0),
    },
  };
}

export type Reducer = (state: Snapshot, event: LiveEvent) => Snapshot;

/**
 * Builds the pure reducer for one scenario. `reduce(state, event)` never
 * mutates `state`, reads no clock and uses no randomness, so the same events
 * always give the same snapshot.
 */
export function createReducer(config: MatchConfig): Reducer {
  const polls = new Map(config.polls.map((p) => [p.id, p]));

  return function reduce(previous, event) {
    const state = { ...advanceTo(previous, event.at), last_seq: event.seq };

    switch (event.type) {
      case 'match_start':
        return { ...state, match: { ...state.match, period: 'first_half', match_clock_ms: 0 } };
      case 'half_time':
        return { ...state, match: { ...state.match, period: 'half_time' } };
      case 'match_resume':
        return { ...state, match: { ...state.match, period: 'second_half' } };
      case 'match_end':
        return { ...state, match: { ...state.match, period: 'full_time' } };
      case 'goal': {
        const side = event.payload.team;
        const score = { ...state.match.score, [side]: state.match.score[side] + 1 };
        return { ...state, match: { ...state.match, score } };
      }
      case 'ad_break_start':
        return { ...state, ad_break: { active: true, started_at_ms: event.at } };
      case 'ad_break_end':
        return { ...state, ad_break: { active: false, started_at_ms: null } };
      case 'poll_open': {
        const poll = polls.get(event.payload.poll_id);
        if (!poll) return state;
        return {
          ...state,
          poll: {
            id: poll.id,
            question: poll.question,
            options: poll.options.map((o) => ({ ...o })),
            state: 'open',
            opened_at_ms: event.at,
            closes_at_ms: event.at + poll.duration_ms,
          },
        };
      }
      case 'poll_close': {
        if (state.poll.id !== event.payload.poll_id || state.poll.state !== 'open') return state;
        return { ...state, poll: { ...state.poll, state: 'closed', closes_at_ms: event.at } };
      }
      case 'flag_change':
        return { ...state, flags: setFlag(state.flags, event.payload.name, event.payload.enabled) };
    }
  };
}

/** Projects a folded state to the current virtual time (the match clock keeps running). */
export function project(state: Snapshot, virtualMs: number): Snapshot {
  return advanceTo(state, virtualMs);
}
