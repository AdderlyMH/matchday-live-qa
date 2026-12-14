import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { FAIL_MODES } from '../engine/vote-engine';
import type { VoteEngine } from '../engine/vote-engine';
import type { LiveSimLink } from '../link/live-sim-link';
import { parseInput, sendError } from './errors';

interface ControlDeps {
  engine: VoteEngine;
  link: LiveSimLink;
}

/** Longest a `wait-for-seq` call may wait. */
export const MAX_WAIT_MS = 10_000;

const NoBody = z
  .union([z.undefined(), z.strictObject({})], { error: 'this route takes no body (or {})' })
  .transform(() => ({}));

const WaitBody = z.strictObject({
  seq: z.int().min(0),
  timeout_ms: z.int().min(1).max(MAX_WAIT_MS).default(5000),
  /** Also wait until vote-service follows this live-sim run (from live-sim's load or reset response): skips a stale applied_seq after a new run. */
  min_run: z.int().min(0).default(0),
});

const FailBody = z.strictObject({
  count: z.int().min(1).max(10_000),
  mode: z.enum(FAIL_MODES),
});

/**
 * The test control API (`/control/*`). Mounted only when VOTE_CONTROL=1;
 * otherwise every route here is a 404. Never expose it outside a test stack.
 */
export function registerControlRoutes(app: FastifyInstance, deps: ControlDeps): void {
  const { engine, link } = deps;
  const position = () => ({ applied_seq: link.appliedSeq, run: link.run });

  app.post('/control/reset', (request, reply) => {
    if (!parseInput(NoBody, request.body, reply, 'body')) return reply;
    // Clears votes and polls (a new run) and resyncs from a fresh live-sim snapshot.
    link.restart();
    return { status: 'reset' };
  });

  app.get('/control/votes', () => ({ votes: engine.votes() }));

  app.get('/control/applied-seq', () => ({ ...position(), live_sim: link.status }));

  app.post('/control/wait-for-seq', async (request, reply) => {
    const body = parseInput(WaitBody, request.body, reply, 'body');
    if (!body) return reply;
    const reached = await link.waitForSeq(body.seq, body.min_run, body.timeout_ms);
    if (!reached) return sendError(reply, 504, { error: 'timeout', ...position() });
    return position();
  });

  app.post('/control/fail-next', (request, reply) => {
    const body = parseInput(FailBody, request.body, reply, 'body');
    if (!body) return reply;
    engine.setFailNext(body.count, body.mode);
    return body;
  });
}
