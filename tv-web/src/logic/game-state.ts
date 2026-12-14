/**
 * The client's match state as a pure reducer: a snapshot, then events in seq
 * order. Ordering and dedupe across messages belong to live-client; the
 * reducer still ignores any event at or below the applied seq, so applying a
 * batch twice changes nothing (R-04).
 */
import { toKnownEvent } from './messages';
import type { KnownEvent, LiveEvent, PollConfigWire, Snapshot } from './messages';

export interface Team {
  id: string;
  name: string;
  short_name: string;
}

export interface PollConfig {
  id: string;
  question: string;
  options: { id: string; label: string }[];
  /** null when only known from a snapshot of a closed poll. */
  duration_ms: number | null;
}

export type PollPhase = 'not_open' | 'open' | 'closed';

export interface PollRuntime {
  phase: PollPhase;
  openedAtMs: number | null;
  /** The planned close while open (if the config is known), the actual close once closed. */
  closesAtMs: number | null;
}

export type FeedKind =
  | 'kick_off'
  | 'goal'
  | 'half_time'
  | 'full_time'
  | 'ad_break_start'
  | 'ad_break_end'
  | 'poll_open'
  | 'poll_close';

export interface FeedItem {
  /** The event id: the stable key (feed-item--<id>). */
  id: string;
  seq: number;
  at: number;
  kind: FeedKind;
  text: string;
}

export interface MatchState {
  home: Team;
  away: Team;
  score: { home: number; away: number };
  period: string;
  /** Match clock value at server virtual time `clockAtMs`. */
  clockMs: number;
  clockAtMs: number;
}

export interface GameState {
  run: number | null;
  appliedSeq: number;
  /** Latest server virtual time seen in the feed (snapshot time or event time). */
  serverTimeMs: number | null;
  match: MatchState | null;
  adBreak: { active: boolean };
  pollConfigs: Record<string, PollConfig>;
  polls: Record<string, PollRuntime>;
  currentPollId: string | null;
  flags: Record<string, boolean>;
  /** Newest first. */
  feed: FeedItem[];
}

export type GameAction =
  | { type: 'snapshot'; snapshot: Snapshot; reset: boolean }
  | { type: 'events'; events: readonly LiveEvent[] }
  | { type: 'poll_configs'; polls: readonly PollConfigWire[] };

export const FEED_LIMIT = 50;

export const initialGameState: GameState = {
  run: null,
  appliedSeq: 0,
  serverTimeMs: null,
  match: null,
  adBreak: { active: false },
  pollConfigs: {},
  polls: {},
  currentPollId: null,
  flags: {},
  feed: [],
};

const RUNNING_PERIODS = new Set(['first_half', 'second_half']);

export function reduceGame(state: GameState, action: GameAction): GameState {
  switch (action.type) {
    case 'snapshot':
      return applySnapshot(state, action.snapshot, action.reset);
    case 'events':
      return action.events.reduce(applyEvent, state);
    case 'poll_configs':
      return applyConfigs(state, action.polls);
  }
}

function applySnapshot(state: GameState, s: Snapshot, reset: boolean): GameState {
  const sameRun = !reset && state.run === s.run;
  const pollConfigs = { ...state.pollConfigs };
  const polls: Record<string, PollRuntime> = sameRun ? { ...state.polls } : {};
  const poll = s.poll;
  if (poll.id !== null) {
    if (!pollConfigs[poll.id] && poll.question !== null) {
      const open = poll.state === 'open';
      pollConfigs[poll.id] = {
        id: poll.id,
        question: poll.question,
        options: poll.options.map((o) => ({ ...o })),
        duration_ms:
          open && poll.opened_at_ms !== null && poll.closes_at_ms !== null
            ? poll.closes_at_ms - poll.opened_at_ms
            : null,
      };
    }
    polls[poll.id] = {
      phase: poll.state === 'open' ? 'open' : poll.state === 'closed' ? 'closed' : 'not_open',
      openedAtMs: poll.opened_at_ms,
      closesAtMs: poll.closes_at_ms,
    };
  }
  return {
    run: s.run,
    appliedSeq: s.last_seq,
    serverTimeMs: s.virtual_ms,
    match: {
      home: { ...s.match.home },
      away: { ...s.match.away },
      score: { ...s.match.score },
      period: s.match.period,
      clockMs: s.match.match_clock_ms,
      clockAtMs: s.virtual_ms,
    },
    adBreak: { active: s.ad_break.active },
    pollConfigs,
    polls,
    currentPollId: poll.id,
    flags: { ...s.flags },
    feed: sameRun ? state.feed : [],
  };
}

function applyConfigs(state: GameState, list: readonly PollConfigWire[]): GameState {
  const pollConfigs: Record<string, PollConfig> = {};
  for (const p of list) {
    pollConfigs[p.id] = { ...p, options: p.options.map((o) => ({ ...o })) };
  }
  // An open poll whose close time was unknown gets it now.
  const polls = { ...state.polls };
  for (const [id, runtime] of Object.entries(polls)) {
    const duration = pollConfigs[id]?.duration_ms;
    const waiting = runtime.phase === 'open' && runtime.closesAtMs === null;
    if (waiting && runtime.openedAtMs !== null && typeof duration === 'number') {
      polls[id] = { ...runtime, closesAtMs: runtime.openedAtMs + duration };
    }
  }
  return { ...state, pollConfigs, polls };
}

function applyEvent(state: GameState, event: LiveEvent): GameState {
  if (event.seq <= state.appliedSeq) return state;
  const next: GameState = {
    ...state,
    appliedSeq: event.seq,
    serverTimeMs: Math.max(state.serverTimeMs ?? event.at, event.at),
  };
  const known = toKnownEvent(event);
  if (!known || !next.match) return next; // unknown types still count their seq (R-08)
  return applyKnown(next, next.match, known);
}

function addFeed(state: GameState, event: KnownEvent, kind: FeedKind, text: string): GameState {
  if (state.feed.some((f) => f.id === event.id)) return state;
  const item: FeedItem = { id: event.id, seq: event.seq, at: event.at, kind, text };
  return { ...state, feed: [item, ...state.feed].slice(0, FEED_LIMIT) };
}

/** The match clock value at server time `atMs`. */
function clockAt(match: MatchState, atMs: number): number {
  const running = RUNNING_PERIODS.has(match.period);
  return match.clockMs + (running ? Math.max(0, atMs - match.clockAtMs) : 0);
}

function withPeriod(match: MatchState, period: string, at: number, clockMs?: number): MatchState {
  return { ...match, period, clockMs: clockMs ?? clockAt(match, at), clockAtMs: at };
}

function applyKnown(state: GameState, match: MatchState, event: KnownEvent): GameState {
  const at = event.at;
  switch (event.type) {
    case 'match_start':
      return addFeed(
        { ...state, match: withPeriod(match, 'first_half', at, 0) },
        event,
        'kick_off',
        'Kick-off',
      );
    case 'half_time':
      return addFeed(
        { ...state, match: withPeriod(match, 'half_time', at) },
        event,
        'half_time',
        'Half time',
      );
    case 'match_resume':
      return { ...state, match: withPeriod(match, 'second_half', at) };
    case 'match_end':
      return addFeed(
        { ...state, match: withPeriod(match, 'full_time', at) },
        event,
        'full_time',
        'Full time',
      );
    case 'goal': {
      const side = event.payload.team;
      const score = { ...match.score, [side]: match.score[side] + 1 };
      const team = match[side].name;
      const scorer = event.payload.scorer ? ` (${event.payload.scorer})` : '';
      const text = `Goal: ${team}${scorer}. ${score.home}–${score.away}`;
      return addFeed({ ...state, match: { ...match, score } }, event, 'goal', text);
    }
    case 'ad_break_start':
      return addFeed({ ...state, adBreak: { active: true } }, event, 'ad_break_start', 'Ad break');
    case 'ad_break_end':
      return addFeed(
        { ...state, adBreak: { active: false } },
        event,
        'ad_break_end',
        'Back to the match',
      );
    case 'poll_open': {
      const id = event.payload.poll_id;
      const phase = state.polls[id]?.phase;
      if (phase === 'open' || phase === 'closed') return state; // never reopened (R-04)
      const config = state.pollConfigs[id];
      const duration = config?.duration_ms ?? null;
      const polls = {
        ...state.polls,
        [id]: {
          phase: 'open' as const,
          openedAtMs: at,
          closesAtMs: duration === null ? null : at + duration,
        },
      };
      const text = config ? `Poll open: ${config.question}` : 'Poll open';
      return addFeed({ ...state, polls, currentPollId: id }, event, 'poll_open', text);
    }
    case 'poll_close': {
      const id = event.payload.poll_id;
      const runtime = state.polls[id];
      if (runtime?.phase === 'closed') return state;
      const polls = {
        ...state.polls,
        [id]: { phase: 'closed' as const, openedAtMs: runtime?.openedAtMs ?? null, closesAtMs: at },
      };
      const config = state.pollConfigs[id];
      const text = config ? `Poll closed: ${config.question}` : 'Poll closed';
      return addFeed({ ...state, polls }, event, 'poll_close', text);
    }
    case 'flag_change':
      return { ...state, flags: { ...state.flags, [event.payload.name]: event.payload.enabled } };
  }
}

/** The match clock at server time `serverNowMs` (frozen when no server time is known). */
export function matchClockMs(state: GameState, serverNowMs: number | null): number {
  if (!state.match) return 0;
  return clockAt(state.match, serverNowMs ?? state.match.clockAtMs);
}

/** `MM:SS`, minutes not capped at 99. */
export function formatMatchClock(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

const PERIOD_LABELS: Record<string, string> = {
  pre_match: 'Pre-match',
  first_half: 'First half',
  half_time: 'Half time',
  second_half: 'Second half',
  full_time: 'Full time',
};

/** A readable period; a value this client does not know is shown as it is (R-08). */
export function periodLabel(period: string): string {
  return PERIOD_LABELS[period] ?? period;
}
