import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { formatPath } from '../scenario/loader';

/** Every error response has this shape. */
export interface ErrorBody {
  error: string;
  details?: unknown;
}

export function sendError(reply: FastifyReply, status: number, error: string, details?: unknown) {
  const body: ErrorBody = details === undefined ? { error } : { error, details };
  return reply.code(status).send(body);
}

/**
 * Validates `value` with `schema`. On failure sends 400 with one entry per bad
 * field and returns `undefined`, so a handler can `if (!input) return reply`.
 */
export function parseInput<S extends z.ZodType>(
  schema: S,
  value: unknown,
  reply: FastifyReply,
  what: string,
): z.output<S> | undefined {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  void sendError(
    reply,
    400,
    `invalid ${what}`,
    result.error.issues.map((i) => ({ path: formatPath(i.path), message: i.message })),
  );
  return undefined;
}
