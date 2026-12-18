import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { EventIdSchema, FlagNameSchema } from '../domain/events';
import { ARRIVALS } from '../engine/engine';
import type { MatchEngine } from '../engine/engine';
import { overrideFlags, UnknownFlagError } from '../flags/flag-store';
import {
  loadScenarioFile,
  SCENARIO_NAME_PATTERN,
  ScenarioError,
  ScenarioNotFoundError,
} from '../scenario/loader';
import { parseInput, sendError } from './errors';
import { CLOSE_SCENARIO_RESET } from './live-hub';
import type { LiveHub } from './live-hub';

interface ControlDeps {
  engine: MatchEngine;
  hub: LiveHub;
  scenariosDir: string;
}

/** Bodyless routes accept no body or `{}`; parsed to `{}` so the `if (!input)` guard holds. */
const NoBody = z
  .union([z.undefined(), z.strictObject({})], { error: 'this route takes no body (or {})' })
  .transform(() => ({}));

const LoadBody = z.strictObject({
  scenario: z
    .string()
    .regex(SCENARIO_NAME_PATTERN, 'must be a scenario file name, for example full-match-demo'),
  /** Initial values for flags the scenario declares (R-07); no flag_change is emitted. */
  flags: z.record(FlagNameSchema, z.boolean()).optional(),
});

/** One day of virtual time is the most one call may advance. */
const MAX_ADVANCE_MS = 86_400_000;

const AdvanceBody = z.strictObject({
  ms: z.int().min(0).max(MAX_ADVANCE_MS),
  arrival: z.enum(ARRIVALS).default('as_emitted'),
});

const FlagParams = z.strictObject({ name: FlagNameSchema });
const FlagBody = z.strictObject({ enabled: z.boolean() });

const DuplicateBody = z.strictObject({
  event_id: EventIdSchema,
});

/**
 * The test control API (`/control/*`). Mounted only when LIVE_SIM_CONTROL=1;
 * otherwise every route here is a 404.
 */
export function registerControlRoutes(app: FastifyInstance, deps: ControlDeps): void {
  const { engine, hub, scenariosDir } = deps;

  app.post('/control/load', (request, reply) => {
    const body = parseInput(LoadBody, request.body, reply, 'body');
    if (!body) return reply;
    try {
      const scenario = loadScenarioFile(scenariosDir, body.scenario);
      try {
        engine.load({ ...scenario, flags: overrideFlags(scenario.flags, body.flags ?? {}) });
      } catch (error) {
        if (!(error instanceof UnknownFlagError)) throw error;
        return sendError(reply, 404, error.message, { known: Object.keys(scenario.flags).sort() });
      }
    } catch (error) {
      if (error instanceof ScenarioNotFoundError) {
        return sendError(reply, 404, error.message, { scenario: body.scenario });
      }
      if (error instanceof ScenarioError) {
        return sendError(reply, 422, `invalid scenario file ${error.file}`, error.issues);
      }
      throw error;
    }
    hub.closeAll(CLOSE_SCENARIO_RESET, 'scenario loaded');
    return { scenario: engine.scenarioName, snapshot: engine.snapshot() };
  });

  app.post('/control/reset', (request, reply) => {
    if (!parseInput(NoBody, request.body, reply, 'body')) return reply;
    engine.reset();
    hub.closeAll(CLOSE_SCENARIO_RESET, 'scenario reset');
    return { scenario: engine.scenarioName, snapshot: engine.snapshot() };
  });

  app.post('/control/start', (request, reply) => {
    if (!parseInput(NoBody, request.body, reply, 'body')) return reply;
    const emitted = engine.start();
    return { ...engine.time(), emitted };
  });

  app.post('/control/pause', (request, reply) => {
    if (!parseInput(NoBody, request.body, reply, 'body')) return reply;
    const emitted = engine.pause();
    return { ...engine.time(), emitted };
  });

  app.post('/control/advance', (request, reply) => {
    const body = parseInput(AdvanceBody, request.body, reply, 'body');
    if (!body) return reply;
    const emitted = engine.advance(body.ms, body.arrival);
    return { ...engine.time(), arrival: body.arrival, emitted };
  });

  app.put('/control/flags/:name', (request, reply) => {
    const params = parseInput(FlagParams, request.params, reply, 'flag name');
    if (!params) return reply;
    const body = parseInput(FlagBody, request.body, reply, 'body');
    if (!body) return reply;
    try {
      return { event: engine.setFlag(params.name, body.enabled) };
    } catch (error) {
      if (error instanceof UnknownFlagError) {
        return sendError(reply, 404, error.message, {
          known: Object.keys(engine.snapshot().flags),
        });
      }
      throw error;
    }
  });

  app.post('/control/inject/duplicate', (request, reply) => {
    const body = parseInput(DuplicateBody, request.body, reply, 'body');
    if (!body) return reply;
    const sockets = hub.size;
    const event = engine.duplicate(body.event_id);
    if (!event) return sendError(reply, 404, `no emitted event ${body.event_id}`);
    return { delivered_to: sockets, event };
  });

  app.post('/control/inject/disconnect', (request, reply) => {
    if (!parseInput(NoBody, request.body, reply, 'body')) return reply;
    return { closed: hub.dropAll() };
  });

  app.get('/control/log', () => ({ run: engine.run, events: engine.events() }));
}
