import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import type { ErrorBody } from '../messages';

export interface FieldIssue {
  path: string;
  message: string;
}

/** Sends `{ error, details? }` plus any extra fields (for example `option_id`, `applied_seq`). */
export function sendError(
  reply: FastifyReply,
  status: number,
  body: ErrorBody & Record<string, unknown>,
) {
  return reply.code(status).send(body);
}

/** Same path format as live-sim: `ms`, `timeline[1].payload`, `(root)`. */
export function formatPath(segments: readonly PropertyKey[]): string {
  if (segments.length === 0) return '(root)';
  return segments
    .map((segment, i) => {
      if (typeof segment === 'number') return `[${segment}]`;
      const key = String(segment);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return i === 0 ? key : `.${key}`;
      return `[${JSON.stringify(key)}]`;
    })
    .join('');
}

export function issuesOf(error: z.ZodError, prefix: PropertyKey[] = []): FieldIssue[] {
  return error.issues.map((i) => ({
    path:
      prefix.length > 0 && i.path.length === 0
        ? prefix.map(String).join('.')
        : formatPath([...prefix, ...i.path]),
    message: i.message,
  }));
}

/** Validates `value`; on failure sends 400 `{ error, details }` and returns undefined. */
export function parseInput<S extends z.ZodType>(
  schema: S,
  value: unknown,
  reply: FastifyReply,
  what: string,
): z.output<S> | undefined {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  void sendError(reply, 400, { error: `invalid ${what}`, details: issuesOf(result.error) });
  return undefined;
}
