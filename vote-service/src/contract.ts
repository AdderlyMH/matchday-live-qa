/**
 * vote-service's contract entry point: the zod schemas of everything
 * vote-service promises to clients (and the request it accepts), for
 * @matchday/contracts to turn into JSON Schema. The schemas live in
 * messages.ts; the two error bodies below are narrowed from ErrorBodySchema,
 * not copied. Only exports and derived schemas: nothing here changes how
 * vote-service behaves. Tested by test/unit/contract.test.ts against real
 * server output.
 */
import { z } from 'zod';
import { ErrorBodySchema, IdempotencyKeySchema, VoteRequestSchema } from './messages';
import { CLOSE_NEW_RUN } from './server/tally-hub';

export {
  ErrorBodySchema,
  HealthSchema,
  IdempotencyKeySchema,
  PollStateMessageSchema,
  PollViewSchema,
  TallyMessageSchema,
  TallySnapshotMessageSchema,
  VoteAcceptedSchema,
  VoteRequestSchema,
  VoteServiceMessageSchema,
} from './messages';
export { CLOSE_NEW_RUN };

/**
 * `POST /polls/:id/votes` as the client sends it: the `Idempotency-Key`
 * header (other headers allowed) and the JSON body.
 */
export const PostVoteRequestSchema = z.strictObject({
  headers: z.looseObject({ 'idempotency-key': IdempotencyKeySchema }),
  body: VoteRequestSchema,
});

/** 409 when the member already voted in this poll: the first vote's option. */
export const AlreadyVotedBodySchema = ErrorBodySchema.extend({
  error: z.literal('already_voted'),
  option_id: z.string(),
});

/** 409 when vote-service had applied the poll's poll_close before the vote (R-13): not counted. */
export const PollClosedBodySchema = ErrorBodySchema.extend({
  error: z.literal('poll_closed'),
});

/** Custom close code on vote-service `GET /live`: a new live-sim run. */
export const TallyCloseCodeSchema = z.literal(CLOSE_NEW_RUN);
