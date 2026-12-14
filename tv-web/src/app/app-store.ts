/**
 * The whole client, without React: the live and vote clients, the game-state
 * reducer, the server clock, one vote flow per poll, and D-pad focus. React
 * subscribes to it (useSyncExternalStore) and only draws `getView()`.
 *
 * One live batch = one state change = one notification, so a batch renders
 * once (R-01).
 */
import { FALLBACK_FOCUS, moveFocus, reconcileFocus } from '../logic/focus-model';
import type { FocusKey, FocusLayout } from '../logic/focus-model';
import { initialGameState, reduceGame } from '../logic/game-state';
import { toKnownEvent } from '../logic/messages';
import type { GameState } from '../logic/game-state';
import { LiveClient } from '../logic/live-client';
import type { LiveBatch } from '../logic/live-client';
import type { Cancel, Scheduler } from '../logic/scheduler';
import { ServerClock } from '../logic/server-clock';
import { toWebSocketUrl } from '../logic/socket';
import type { ConnectionStatus, SocketFactory } from '../logic/socket';
import { VoteClient } from '../logic/vote-client';
import type { TallyState } from '../logic/vote-client';
import { VoteFlow } from '../logic/vote-flow';
import type { VoteStatus } from '../logic/vote-flow';
import { createApi } from './api';
import type { Api, FetchLike } from './api';
import type { Settings } from './settings';
import {
  buildView,
  DISMISS_FOCUS_ID,
  focusLayout,
  optionFocusId,
  pollsEnabled,
} from './view-model';
import type { ViewModel } from './view-model';

/** How often server time is read from live-sim GET /time. */
export const TIME_SYNC_MS = 1000;
/** How often the countdown redraws in realtime mode while a poll is open. */
export const COUNTDOWN_TICK_MS = 250;

export interface AppDeps {
  settings: Settings;
  /** The page URL: relative bases resolve against it. */
  pageUrl: string;
  fetch: FetchLike;
  createSocket: SocketFactory;
  scheduler: Scheduler;
  /** A clock that never jumps (performance.now in the browser). */
  monotonic: () => number;
  /** Makes an Idempotency-Key for a poll. */
  newKey: (pollId: string) => string;
}

export type AppView = ViewModel & {
  /** Shared element id of the element with D-pad focus. */
  focus: string;
  /** Text of the aria-live announcer. */
  announcement: string;
};

export class AppStore {
  private readonly api: Api;
  private readonly clock: ServerClock;
  private readonly live: LiveClient;
  private readonly votes: VoteClient;
  private readonly listeners = new Set<() => void>();
  private game: GameState = initialGameState;
  private tallies: TallyState = {};
  private voteStatuses: Record<string, VoteStatus> = {};
  private readonly flows = new Map<string, VoteFlow>();
  private readonly dismissed = new Set<string>();
  private liveStatus: ConnectionStatus = 'connecting';
  private voteStatus: ConnectionStatus = 'connecting';
  private focus = FALLBACK_FOCUS;
  private layout: FocusLayout = { groups: [] };
  private announcement = '';
  private view: AppView;
  private running = false;
  private cancelTimeSync: Cancel | null = null;
  private cancelTick: Cancel | null = null;
  private configsRequested = new Set<string>();

  constructor(private readonly deps: AppDeps) {
    const { settings, pageUrl, scheduler, createSocket } = deps;
    this.api = createApi(settings, pageUrl, deps.fetch);
    this.clock = new ServerClock(deps.monotonic);
    this.live = new LiveClient({
      url: toWebSocketUrl(settings.live, '/live', pageUrl),
      createSocket,
      scheduler,
      prepare: () => this.loadConfigs(),
      onBatch: (batch) => this.applyBatch(batch),
      onStatus: (status) => {
        this.liveStatus = status;
        this.refresh();
      },
    });
    this.votes = new VoteClient({
      url: toWebSocketUrl(settings.vote, '/live', pageUrl),
      createSocket,
      scheduler,
      onTallies: (tallies) => {
        this.tallies = tallies;
        this.refresh();
      },
      onStatus: (status) => {
        this.voteStatus = status;
        this.refresh();
      },
    });
    this.view = this.compute();
  }

  // ------------------------------------------------------------ lifecycle

  start(): void {
    if (this.running) return;
    this.running = true;
    this.live.start();
    this.votes.start();
    this.syncTime();
  }

  stop(): void {
    this.running = false;
    this.live.stop();
    this.votes.stop();
    this.cancelTimeSync?.();
    this.cancelTick?.();
    this.cancelTimeSync = this.cancelTick = null;
    for (const flow of this.flows.values()) flow.dispose();
  }

  // ------------------------------------------------------------ React side

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): AppView => this.view;

  /** Handles one D-pad key. Always true: the caller prevents the browser's default (Back never leaves). */
  press(key: FocusKey): boolean {
    const result = moveFocus(this.layout, this.focus, key);
    this.focus = result.focus;
    if (result.action.type === 'activate') this.activateId(result.action.id);
    this.refresh();
    return true;
  }

  /** Activates an element directly (a pointer click): the same as focusing it and pressing OK. */
  activate(id: string): void {
    this.activateId(id);
    this.refresh();
  }

  private activateId(id: string): void {
    const poll = this.view.poll;
    if (!poll) return;
    if (id === DISMISS_FOCUS_ID && poll.phase === 'results') {
      this.dismissed.add(poll.id);
      this.focus = FALLBACK_FOCUS;
      return;
    }
    const option = poll.options.find((o) => optionFocusId(o.id) === id);
    if (option && poll.selectable) this.flowFor(poll.id).vote(option.id);
  }

  // ------------------------------------------------------------ state changes

  private applyBatch(batch: LiveBatch): void {
    // Connected from the batch that paints the first snapshot: one state change, one commit.
    if (batch.connected) this.liveStatus = 'connected';
    let game = this.game;
    if (batch.snapshot) {
      const { snapshot, reset } = batch.snapshot;
      if (reset || snapshot.run !== game.run) this.newRun();
      game = reduceGame(game, { type: 'snapshot', snapshot, reset });
      this.clock.sync(snapshot.virtual_ms);
    }
    const goals = batch.events.flatMap((e) => {
      const known = e.seq > game.appliedSeq ? toKnownEvent(e) : null;
      return known?.type === 'goal' ? [known.payload] : [];
    });
    if (batch.events.length > 0) {
      game = reduceGame(game, { type: 'events', events: batch.events });
      for (const e of batch.events) this.clock.observe(e.at);
    }
    this.game = game;
    if (goals.length > 0 && game.match) {
      const m = game.match;
      const score = `${m.home.name} ${m.score.home}, ${m.away.name} ${m.score.away}.`;
      this.announcement = goals
        .map((g) => `Goal for ${m[g.team].name}${g.scorer ? `, ${g.scorer}` : ''}. ${score}`)
        .join(' ');
    }
    for (const flow of this.flows.values()) flow.setEnabled(pollsEnabled(game));
    this.requestMissingConfig();
    this.refresh();
  }

  private newRun(): void {
    for (const flow of this.flows.values()) flow.dispose();
    this.flows.clear();
    this.voteStatuses = {};
    this.dismissed.clear();
    this.configsRequested.clear();
  }

  private flowFor(pollId: string): VoteFlow {
    let flow = this.flows.get(pollId);
    if (!flow) {
      flow = new VoteFlow({
        pollId,
        memberId: this.deps.settings.member,
        send: this.api.sendVote,
        scheduler: this.deps.scheduler,
        newKey: () => this.deps.newKey(pollId),
        onChange: (status) => {
          this.voteStatuses = { ...this.voteStatuses, [pollId]: status };
          this.refresh();
        },
      });
      flow.setEnabled(pollsEnabled(this.game));
      this.flows.set(pollId, flow);
    }
    return flow;
  }

  private async loadConfigs(): Promise<void> {
    const polls = await this.api.getPolls();
    this.game = reduceGame(this.game, { type: 'poll_configs', polls });
    this.refresh();
  }

  /** A poll opened that GET /polls did not list (should not happen): ask again, once per poll. */
  private requestMissingConfig(): void {
    const id = this.game.currentPollId;
    if (id === null || this.game.pollConfigs[id] || this.configsRequested.has(id)) return;
    this.configsRequested.add(id);
    this.loadConfigs().catch(() => this.configsRequested.delete(id));
  }

  private syncTime(): void {
    this.cancelTimeSync = null;
    const next = () => {
      if (this.running)
        this.cancelTimeSync = this.deps.scheduler.schedule(TIME_SYNC_MS, () => this.syncTime());
    };
    this.api.getTime().then((time) => {
      if (!this.running) return;
      this.clock.sync(time.virtual_ms, time.mode === 'realtime' ? 'realtime' : 'manual');
      this.refresh();
      next();
    }, next);
  }

  // ------------------------------------------------------------ view

  private compute(): AppView {
    const view = buildView({
      game: this.game,
      tallies: this.tallies,
      votes: this.voteStatuses,
      dismissed: this.dismissed,
      liveStatus: this.liveStatus,
      voteStatus: this.voteStatus,
      serverNowMs: this.clock.now(),
    });
    const layout = focusLayout(view);
    this.focus = reconcileFocus(this.layout, layout, this.focus);
    this.layout = layout;
    const previous = this.view as AppView | undefined;
    if (
      view.poll?.phase === 'open' &&
      (previous?.poll?.id !== view.poll.id || previous.poll.phase !== 'open')
    ) {
      this.announcement = `Poll open: ${view.poll.question}`;
    }
    return { ...view, focus: this.focus, announcement: this.announcement };
  }

  private refresh(): void {
    this.view = this.compute();
    this.scheduleTick();
    for (const listener of this.listeners) listener();
  }

  private scheduleTick(): void {
    if (this.cancelTick || !this.running) return;
    if (this.clock.mode !== 'realtime' || this.view.poll?.phase !== 'open') return;
    this.cancelTick = this.deps.scheduler.schedule(COUNTDOWN_TICK_MS, () => {
      this.cancelTick = null;
      this.refresh();
    });
  }
}
