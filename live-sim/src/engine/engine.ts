import type { Clock } from '../clock/clock';
import { envelope } from '../domain/events';
import type { LiveEvent, TimelineEntry } from '../domain/events';
import { createReducer, initialState, project } from '../domain/state';
import type { Reducer, Snapshot } from '../domain/state';
import { FlagStore } from '../flags/flag-store';
import type { PollConfig, Scenario } from '../scenario/schema';

/**
 * How events emitted in one call reach sockets.
 * - `as_emitted`: in seq order.
 * - `reversed_within_tick`: events that share a virtual time arrive in reverse
 *   order, while their seq numbers stay as emitted (risk R-04, out-of-order
 *   arrival). State is always folded in seq order.
 */
export const ARRIVALS = ['as_emitted', 'reversed_within_tick'] as const;
export type Arrival = (typeof ARRIVALS)[number];

export type DeliveryKind = 'live' | 'duplicate';

/**
 * Where run ids come from: wall-clock ms (`Date.now`) by default. Only the
 * run id reads it, never the event path, so event logs and their determinism
 * hashes are unchanged (the run is not in the envelope).
 */
export type RunClock = () => number;

export interface EngineOptions {
  /** Tests that compare run numbers pass `() => 0`: runs then count 1, 2, 3 … */
  runClock?: RunClock;
}
export type DeliveryListener = (events: readonly LiveEvent[], kind: DeliveryKind) => void;

/** The snapshot as served: the folded state plus the run it belongs to. */
export type LiveSnapshot = { run: number } & Snapshot;

/** A poll's state in the current run, as `GET /polls/:id` reports it. */
export const POLL_LIFECYCLES = ['not_open', 'open', 'closed'] as const;
export type PollLifecycle = (typeof POLL_LIFECYCLES)[number];

/** A poll's configuration plus its state in the current run (`GET /polls/:id`). */
export type PollStatus = PollConfig & {
  run: number;
  state: PollLifecycle;
  opened_at_ms: number | null;
  closed_at_ms: number | null;
  opened_seq: number | null;
  closed_seq: number | null;
};

/** Orders a batch of emitted events for delivery. Never changes the events themselves. */
export function arrange(events: readonly LiveEvent[], arrival: Arrival): LiveEvent[] {
  if (arrival === 'as_emitted') return [...events];
  const out: LiveEvent[] = [];
  let group: LiveEvent[] = [];
  for (const event of events) {
    if (group.length > 0 && group[0]!.at !== event.at) {
      out.push(...group.reverse());
      group = [];
    }
    group.push(event);
  }
  out.push(...group.reverse());
  return out;
}

/**
 * Plays one scenario on a virtual clock. Every not-yet-emitted timeline entry
 * whose `at` is at or before the clock's time is emitted, in listed order,
 * synchronously, on `start`, on `advance` (running or paused) and, while the
 * clock is running, on every read (`tick`, `snapshot`, `time`). After `load`
 * the engine sits just before t+0: the snapshot is the scenario's initial
 * state, and nothing is emitted until the show is started or advanced.
 */
export class MatchEngine {
  private scenario!: Scenario;
  private reduce!: Reducer;
  private flags!: FlagStore;
  private state!: Snapshot;
  private log: LiveEvent[] = [];
  /**
   * Identifies one play-through. Seq numbers restart in each run, so a client
   * needs the run to tell a resume from a new run. Not part of the event
   * envelope. Each load or reset takes the run clock's reading (wall-clock ms)
   * or one above the last run, whichever is higher, so runs only go up within
   * a process, and a restarted process starts above every run of the one
   * before (it would have to have made more than one load per ms, or the wall
   * clock set back by more than the restart took, to meet one of them). Within
   * JavaScript's safe integers until the year 285 000 (chaos CH-007, ADR 0014).
   */
  private currentRun = 0;
  private readonly runClock: RunClock;
  private cursor = 0;
  private readonly listeners = new Set<DeliveryListener>();

  constructor(
    private readonly clock: Clock,
    scenario: Scenario,
    options: EngineOptions = {},
  ) {
    this.runClock = options.runClock ?? Date.now;
    this.load(scenario);
  }

  get scenarioName(): string {
    return this.scenario.name;
  }

  /** A poll's configuration from the loaded scenario, or undefined if it declares no such poll. */
  pollConfig(id: string): PollConfig | undefined {
    return this.scenario.polls.find((p) => p.id === id);
  }

  /**
   * Every poll the loaded scenario declares, as copies, in scenario order.
   * Clients read it (`GET /polls`) to know a poll's configuration before its
   * poll_open arrives, so the poll can render in the same frame (R-01).
   */
  pollConfigs(): PollConfig[] {
    return this.scenario.polls.map((p) => ({ ...p, options: p.options.map((o) => ({ ...o })) }));
  }

  get mode(): Clock['mode'] {
    return this.clock.mode;
  }

  /** Replaces the scenario and rewinds to just before t+0 (clock at 0, paused, empty log). */
  load(scenario: Scenario): void {
    this.clock.reset();
    this.scenario = scenario;
    this.reduce = createReducer({ polls: scenario.polls });
    this.flags = new FlagStore(scenario.flags);
    this.state = initialState({
      home: scenario.teams.home,
      away: scenario.teams.away,
      flags: scenario.flags,
      ad_break: scenario.initial.ad_break,
      match: scenario.initial.match,
    });
    this.log = [];
    this.cursor = 0;
    this.currentRun = Math.max(this.currentRun + 1, Math.floor(this.runClock()));
  }

  /** Rewinds the current scenario to just before t+0. */
  reset(): void {
    this.load(this.scenario);
  }

  start(): LiveEvent[] {
    this.clock.start();
    return this.emitDue('as_emitted');
  }

  pause(): LiveEvent[] {
    const emitted = this.tick();
    this.clock.pause();
    return emitted;
  }

  advance(ms: number, arrival: Arrival = 'as_emitted'): LiveEvent[] {
    this.clock.advance(ms);
    return this.emitDue(arrival);
  }

  /**
   * Catches up with a running clock (realtime time moves on its own). Does
   * nothing while paused, so reading state never starts the show.
   */
  tick(): LiveEvent[] {
    return this.clock.isRunning() ? this.emitDue('as_emitted') : [];
  }

  /** Emits every due timeline entry. Returns what was emitted, in seq order. */
  private emitDue(arrival: Arrival): LiveEvent[] {
    const now = this.clock.now();
    const emitted: LiveEvent[] = [];
    let next = this.scenario.timeline[this.cursor];
    while (next && next.at <= now) {
      emitted.push(this.apply(next));
      this.cursor += 1;
      next = this.scenario.timeline[this.cursor];
    }
    if (emitted.length > 0) this.deliver(arrange(emitted, arrival), 'live');
    return emitted;
  }

  /**
   * Changes a declared flag by emitting a `flag_change` at the current virtual
   * time. Due timeline entries are emitted first, so `at` never goes backwards.
   */
  setFlag(name: string, enabled: boolean): LiveEvent {
    this.flags.assertChangeable(name);
    this.tick();
    const event = this.apply({
      at: this.clock.now(),
      type: 'flag_change',
      payload: { name, enabled },
    });
    this.deliver([event], 'live');
    return event;
  }

  /** Re-delivers an already emitted event, same id and seq (risk R-04). State does not change. */
  duplicate(eventId: string): LiveEvent | undefined {
    const event = this.log.find((e) => e.id === eventId);
    if (event) this.deliver([event], 'duplicate');
    return event;
  }

  get run(): number {
    return this.currentRun;
  }

  /**
   * The poll's configuration and its state in the current run, derived from
   * the event log, so it is right for every poll, not only the current one.
   * Moves only forward: not_open -> open -> closed (a later poll_open does not
   * reopen a closed poll). Undefined if the scenario declares no such poll.
   */
  pollStatus(id: string): PollStatus | undefined {
    const config = this.pollConfig(id);
    if (!config) return undefined;
    this.tick();
    let opened: LiveEvent | undefined;
    let closed: LiveEvent | undefined;
    for (const event of this.log) {
      if (closed || !('poll_id' in event.payload) || event.payload.poll_id !== id) continue;
      if (event.type === 'poll_open' && !opened) opened = event;
      if (event.type === 'poll_close' && opened) closed = event;
    }
    return {
      ...config,
      run: this.currentRun,
      state: closed ? 'closed' : opened ? 'open' : 'not_open',
      opened_at_ms: opened?.at ?? null,
      closed_at_ms: closed?.at ?? null,
      opened_seq: opened?.seq ?? null,
      closed_seq: closed?.seq ?? null,
    };
  }

  snapshot(): LiveSnapshot {
    this.tick();
    return { run: this.currentRun, ...project(this.state, this.clock.now()) };
  }

  time(): { virtual_ms: number; running: boolean; mode: Clock['mode'] } {
    this.tick();
    return { virtual_ms: this.clock.now(), running: this.clock.isRunning(), mode: this.clock.mode };
  }

  /** Every event emitted in this run, in seq order. */
  events(): readonly LiveEvent[] {
    return this.log;
  }

  eventsAfter(seq: number): LiveEvent[] {
    return this.log.filter((e) => e.seq > seq);
  }

  /** Timeline entries not emitted yet. */
  pending(): number {
    return this.scenario.timeline.length - this.cursor;
  }

  onDeliver(listener: DeliveryListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private apply(entry: TimelineEntry): LiveEvent {
    const event = envelope(this.log.length + 1, entry);
    this.state = this.reduce(this.state, event);
    this.log.push(event);
    return event;
  }

  private deliver(events: readonly LiveEvent[], kind: DeliveryKind): void {
    for (const listener of this.listeners) listener(events, kind);
  }
}
