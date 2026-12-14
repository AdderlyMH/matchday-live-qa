/**
 * live-sim's public entry point for other workspaces (for example vote-service
 * tests that start a real live-sim in-process). The server process itself
 * starts from main.ts.
 */
export { createLiveSim, createClock, REALTIME_TICK_MS } from './server/create';
export type { LiveSim, CreateOptions } from './server/create';
export { readConfig, DEFAULT_SCENARIOS_DIR } from './config';
export type { Config } from './config';
export { CLOSE_SCENARIO_RESET } from './server/live-hub';
export type { LiveMessage } from './server/live-hub';
export { ManualClock, RealtimeClock } from './clock/clock';
export type { Clock, ClockMode, TimeSource } from './clock/clock';
export { MatchEngine } from './engine/engine';
export type { Arrival, LiveSnapshot, PollLifecycle, PollStatus } from './engine/engine';
export type { EventType, LiveEvent } from './domain/events';
export type { Snapshot, Period, PollOption, TeamInfo } from './domain/state';
export type { PollConfig, Scenario } from './scenario/schema';
