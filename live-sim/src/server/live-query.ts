import { z } from 'zod';

/**
 * The query of `GET /live`: no query for a snapshot, or `since` and `run`
 * together to resume (see LiveHub.join). Both arrive as strings.
 *
 * The meta block only describes the "go together" rule for the generated JSON
 * Schema (`dependentRequired`); zod enforces it with the refinement below.
 */
export const LiveQuerySchema = z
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
  })
  .meta({ dependentRequired: { since: ['run'], run: ['since'] } });

export type LiveQuery = z.output<typeof LiveQuerySchema>;
