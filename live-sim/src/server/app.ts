import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { z } from 'zod';
import { KeySchema } from '../domain/events';
import type { MatchEngine } from '../engine/engine';
import { registerControlRoutes } from './control-routes';
import { parseInput, sendError } from './errors';
import { LiveHub } from './live-hub';

export interface AppOptions {
  engine: MatchEngine;
  /** Folder `POST /control/load` reads scenarios from. */
  scenariosDir: string;
  /** Mount the test control API. Off unless LIVE_SIM_CONTROL=1. */
  control: boolean;
  /**
   * Realtime mode only: how often (wall ms) to emit due events to sockets.
   * Leave out to emit only when the clock is read (HTTP calls, new sockets).
   */
  tickIntervalMs?: number;
  logger?: FastifyServerOptions['logger'];
}

const LiveQuerySchema = z
  .strictObject({
    since: z.string().regex(/^\d+$/, 'must be a whole number >= 0').transform(Number).optional(),
    run: z
      .string()
      .regex(/^[1-9]\d*$/, 'must be a whole number >= 1')
      .transform(Number)
      .optional(),
  })
  .superRefine((query, ctx) => {
    if ((query.since === undefined) !== (query.run === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: [query.since === undefined ? 'since' : 'run'],
        message: 'since and run go together: send both to resume, or neither for a snapshot',
      });
    }
  });

function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

const PollParams = z.strictObject({ id: KeySchema });

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { engine } = options;
  const app = Fastify({ logger: options.logger ?? false });
  const hub = new LiveHub(engine);

  // Accept an empty JSON body as "no body", so bodyless POSTs work with any client.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text.trim() === '') return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(httpError(400, 'request body is not valid JSON'), undefined);
    }
  });

  // Windows PowerShell 5.1 sends `Invoke-RestMethod -Method Post` with no body as an
  // empty form. Treat that as "no body"; any real form body is refused.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => {
      const text = typeof body === 'string' ? body : body.toString('utf8');
      if (text.trim() === '') return done(null, undefined);
      done(httpError(415, 'send a JSON body with content-type application/json'), undefined);
    },
  );

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error(error);
      return sendError(reply, 500, 'internal error');
    }
    return sendError(reply, status, error.message, error.code ? { code: error.code } : undefined);
  });

  app.setNotFoundHandler((request, reply) =>
    sendError(reply, 404, 'not found', { method: request.method, url: request.url }),
  );

  await app.register(websocket);

  app.get('/health', () => ({ status: 'ok' }));
  app.get('/time', () => engine.time());
  app.get('/snapshot', () => engine.snapshot());
  app.get('/flags', () => engine.snapshot().flags);

  // Every declared poll's configuration (not a control): clients read it before
  // poll_open arrives, so a poll can render in the frame the ad overlay closes (R-01).
  app.get('/polls', () => ({ polls: engine.pollConfigs() }));

  // Poll configuration and its state in this run (not a control): vote-service reads it.
  app.get('/polls/:id', (request, reply) => {
    const params = parseInput(PollParams, request.params, reply, 'poll id');
    if (!params) return reply;
    const poll = engine.pollStatus(params.id);
    if (!poll) return sendError(reply, 404, `unknown poll ${params.id}`);
    return poll;
  });

  app.get(
    '/live',
    {
      websocket: true,
      preValidation: async (request, reply) => {
        if (!parseInput(LiveQuerySchema, request.query, reply, 'query')) return reply;
      },
    },
    (socket, request) => {
      const query = LiveQuerySchema.parse(request.query);
      hub.join(
        socket,
        query.since !== undefined && query.run !== undefined
          ? { since: query.since, run: query.run }
          : undefined,
      );
    },
  );

  if (options.control) {
    registerControlRoutes(app, { engine, hub, scenariosDir: options.scenariosDir });
  }

  if (engine.mode === 'realtime' && options.tickIntervalMs !== undefined) {
    const timer = setInterval(() => engine.tick(), options.tickIntervalMs);
    timer.unref();
    app.addHook('onClose', () => clearInterval(timer));
  }

  app.addHook('preClose', () => hub.dispose());

  return app;
}
