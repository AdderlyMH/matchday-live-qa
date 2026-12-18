import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { ManualClock, RealtimeClock } from '../clock/clock';
import type { Clock, TimeSource } from '../clock/clock';
import type { Config } from '../config';
import { MatchEngine } from '../engine/engine';
import type { RunClock } from '../engine/engine';
import { loadScenarioFile } from '../scenario/loader';
import { buildApp } from './app';

/** Realtime mode emits due events to sockets this often (wall ms). */
export const REALTIME_TICK_MS = 50;

export interface LiveSim {
  app: FastifyInstance;
  engine: MatchEngine;
}

export interface CreateOptions {
  /** Wall clock for realtime mode; tests pass a fake one. */
  timeSource?: TimeSource;
  logger?: FastifyServerOptions['logger'];
  /** Where run ids come from (default: wall-clock ms); tests that compare run numbers pin it. */
  runClock?: RunClock;
}

export function createClock(config: Pick<Config, 'clock' | 'rate'>, timeSource: TimeSource): Clock {
  return config.clock === 'realtime'
    ? new RealtimeClock(timeSource, config.rate)
    : new ManualClock();
}

/**
 * Wires a live-sim from config: loads the start scenario and builds the app.
 * In realtime mode the show starts running at once (there may be no control
 * API to start it); in manual mode it waits just before t+0.
 */
export async function createLiveSim(
  config: Omit<Config, 'port' | 'host'>,
  options: CreateOptions = {},
): Promise<LiveSim> {
  const clock = createClock(config, options.timeSource ?? (() => performance.now()));
  const engine = new MatchEngine(clock, loadScenarioFile(config.scenariosDir, config.scenario), {
    ...(options.runClock ? { runClock: options.runClock } : {}),
  });
  const app = await buildApp({
    engine,
    control: config.control,
    scenariosDir: config.scenariosDir,
    tickIntervalMs: REALTIME_TICK_MS,
    logger: options.logger,
  });
  if (clock.mode === 'realtime') engine.start();
  return { app, engine };
}
