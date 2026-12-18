/**
 * What the screen shows, derived from state by pure functions. Components only
 * draw a ViewModel; every rule about what is visible lives here.
 */
import { formatMatchClock, matchClockMs, periodLabel } from '../logic/game-state';
import type { FeedItem, GameState } from '../logic/game-state';
import type { FocusLayout } from '../logic/focus-model';
import { FALLBACK_FOCUS } from '../logic/focus-model';
import { formatCountdown, timeLeftMs } from '../logic/server-clock';
import type { ConnectionStatus } from '../logic/socket';
import type { TallyState } from '../logic/vote-client';
import { voteStatusText } from '../logic/vote-flow';
import type { VoteStatus } from '../logic/vote-flow';
import { overlayVersion } from './flags';
import type { OverlayVersion } from './flags';

export interface PollOptionView {
  id: string;
  label: string;
  count: number;
  percent: number;
  /** The member's vote (sending, counted, or the one already on record). */
  chosen: boolean;
}

export interface PollView {
  id: string;
  question: string;
  phase: 'open' | 'results';
  options: PollOptionView[];
  total: number;
  countdown: string;
  voteStatus: string;
  selectable: boolean;
}

export interface MatchView {
  homeName: string;
  awayName: string;
  homeShort: string;
  awayShort: string;
  homeScore: number;
  awayScore: number;
  clock: string;
  period: string;
}

export interface ViewModel {
  connectionDown: boolean;
  match: MatchView | null;
  playerState: 'playing' | 'ad';
  adVisible: boolean;
  poll: PollView | null;
  feed: FeedItem[];
  /** Which player overlay draws ad-overlay, poll-panel and connection-banner (overlay.v2, R-07). */
  overlayVersion: OverlayVersion;
}

export interface ViewInput {
  game: GameState;
  tallies: TallyState;
  votes: Readonly<Record<string, VoteStatus>>;
  dismissed: ReadonlySet<string>;
  liveStatus: ConnectionStatus;
  voteStatus: ConnectionStatus;
  serverNowMs: number | null;
}

export function pollsEnabled(game: GameState): boolean {
  return game.flags['polls.enabled'] !== false;
}

/**
 * The poll panel shows only when ALL hold: the poll is open (or closed and its
 * results not dismissed yet), no ad break is active (R-01), the kill switch
 * polls.enabled is not off (R-06), and the poll's configuration is known.
 */
export function isPollPanelVisible(game: GameState, dismissed: ReadonlySet<string>): boolean {
  const id = game.currentPollId;
  if (id === null) return false;
  const runtime = game.polls[id];
  if (!runtime || !game.pollConfigs[id]) return false;
  if (game.adBreak.active || !pollsEnabled(game)) return false;
  if (runtime.phase === 'open') return true;
  return runtime.phase === 'closed' && !dismissed.has(id);
}

function chosenOption(status: VoteStatus | undefined): string | null {
  if (!status) return null;
  switch (status.kind) {
    case 'sending':
    case 'voted':
    case 'already_voted':
      return status.optionId;
    default:
      return null;
  }
}

function buildPoll(input: ViewInput): PollView | null {
  const { game } = input;
  if (!isPollPanelVisible(game, input.dismissed)) return null;
  const id = game.currentPollId!;
  const config = game.pollConfigs[id]!;
  const runtime = game.polls[id]!;
  const tally = input.tallies[id];
  const total = tally?.total ?? 0;
  const status = input.votes[id];
  const chosen = chosenOption(status);
  const open = runtime.phase === 'open';
  const label = (optionId: string) =>
    config.options.find((o) => o.id === optionId)?.label ?? optionId;

  return {
    id,
    question: config.question,
    phase: open ? 'open' : 'results',
    options: config.options.map((o) => {
      const count = tally?.counts[o.id] ?? 0;
      return {
        id: o.id,
        label: o.label,
        count,
        percent: total > 0 ? Math.round((count / total) * 100) : 0,
        chosen: chosen === o.id,
      };
    }),
    total,
    countdown: open ? formatCountdown(timeLeftMs(runtime.closesAtMs, input.serverNowMs)) : 'Closed',
    voteStatus: voteStatusText(status ?? { kind: 'idle' }, label),
    selectable: open,
  };
}

export function buildView(input: ViewInput): ViewModel {
  const { game } = input;
  const m = game.match;
  return {
    connectionDown: input.liveStatus !== 'connected' || input.voteStatus !== 'connected',
    match: m && {
      homeName: m.home.name,
      awayName: m.away.name,
      homeShort: m.home.short_name,
      awayShort: m.away.short_name,
      homeScore: m.score.home,
      awayScore: m.score.away,
      clock: formatMatchClock(matchClockMs(game, input.serverNowMs)),
      period: periodLabel(m.period),
    },
    playerState: game.adBreak.active ? 'ad' : 'playing',
    adVisible: game.adBreak.active,
    poll: buildPoll(input),
    feed: game.feed,
    overlayVersion: overlayVersion(game.flags),
  };
}

export const optionFocusId = (optionId: string) => `poll-option--${optionId}`;
export const DISMISS_FOCUS_ID = 'poll-dismiss';

/** The D-pad layout of a view: the poll panel (left, over the player), then the feed. */
export function focusLayout(view: ViewModel): FocusLayout {
  const poll = view.poll;
  const pollItems =
    poll === null
      ? []
      : poll.phase === 'open'
        ? poll.options.map((o) => optionFocusId(o.id))
        : [DISMISS_FOCUS_ID];
  return {
    groups: [
      { id: 'poll', items: pollItems, claimsFocus: true },
      { id: 'feed', items: [FALLBACK_FOCUS] },
    ],
  };
}
