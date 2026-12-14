import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { z } from 'zod';
import type { VoteEngine } from '../engine/vote-engine';
import type { LiveSimLink } from '../link/live-sim-link';
import { LiveSimUnavailableError } from '../link/poll-config-source';
import { IdempotencyKeySchema, VoteRequestSchema } from '../messages';
import type { Health, VoteAccepted } from '../messages';
import type { StoredVote } from '../store/store';
import { registerControlRoutes } from './control-routes';
import { issuesOf, parseInput, sendError } from './errors';
import type { TallyHub } from './tally-hub';

export interface AppOptions {
  engine: VoteEngine;
  link: LiveSimLink;
  hub: TallyHub;
  /** Mount the test control API. Off unless VOTE_CONTROL=1. */
  control: boolean;
  logger?: FastifyServerOptions['logger'];
}

const PollParams = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be lowercase kebab-case, for example poll-1'),
});

function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

function accepted(vote: StoredVote): VoteAccepted {
  const { vote_id, poll_id, member_id, option_id, accepted_at_seq } = vote;
  return { vote_id, poll_id, member_id, option_id, accepted_at_seq };
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { engine, link, hub } = options;
  const app = Fastify({ logger: options.logger ?? false });

  // Same body rules as live-sim: an empty JSON body is "no body"; an empty
  // form body (Windows PowerShell 5.1 Invoke-RestMethod) is "no body" too.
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
      return sendError(reply, 500, { error: 'internal error' });
    }
    return sendError(reply, status, {
      error: error.message,
      ...(error.code ? { details: { code: error.code } } : {}),
    });
  });

  app.setNotFoundHandler((request, reply) =>
    sendError(reply, 404, {
      error: 'not found',
      details: { method: request.method, url: request.url },
    }),
  );

  await app.register(websocket);

  app.get('/health', (): Health => ({
    status: 'ok',
    live_sim: link.status,
    applied_seq: link.appliedSeq,
  }));

  app.get('/polls/:id', async (request, reply) => {
    const params = parseInput(PollParams, request.params, reply, 'poll id');
    if (!params) return reply;
    try {
      const view = await engine.pollView(params.id);
      if (!view) return sendError(reply, 404, { error: 'unknown_poll' });
      return view;
    } catch (error) {
      if (error instanceof LiveSimUnavailableError) {
        return sendError(reply, 503, { error: 'live_sim_unavailable' });
      }
      throw error;
    }
  });

  app.post('/polls/:id/votes', async (request, reply) => {
    const params = parseInput(PollParams, request.params, reply, 'poll id');
    if (!params) return reply;
    const key = IdempotencyKeySchema.safeParse(request.headers['idempotency-key']);
    const body = VoteRequestSchema.safeParse(request.body);
    if (!key.success || !body.success) {
      return sendError(reply, 400, {
        error: 'invalid vote',
        details: [
          ...(key.success ? [] : issuesOf(key.error, ['idempotency-key'])),
          ...(body.success ? [] : issuesOf(body.error)),
        ],
      });
    }

    const outcome = await engine.vote(params.id, key.data, body.data);
    switch (outcome.kind) {
      case 'rejected':
        return sendError(reply, outcome.status, outcome.body);
      case 'replay':
        return reply.code(200).header('idempotent-replay', 'true').send(accepted(outcome.vote));
      case 'accepted':
        if (outcome.dropResponse) {
          // Injected lost acknowledgement (R-03): the vote is committed, the client hears nothing.
          reply.hijack();
          request.raw.socket.destroy();
          return reply;
        }
        return reply.code(201).send(accepted(outcome.vote));
    }
  });

  app.get('/live', { websocket: true }, (socket) => hub.join(socket));

  if (options.control) registerControlRoutes(app, { engine, link });

  return app;
}
