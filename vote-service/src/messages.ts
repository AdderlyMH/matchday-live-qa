/**
 * Every message vote-service sends or receives, as zod schemas, in one place
 * so phase 5 can turn them into contracts.
 *
 * - Sent by vote-service: strict schemas (exactly what we promise).
 * - Received from live-sim: loose schemas (only the fields we rely on; unknown
 *   fields and event types are ignored, risk R-08).
 */
import { z } from 'zod';

// ---------------------------------------------------------------- shared

export const POLL_STATES = ['not_open', 'open', 'closed'] as const;
export const PollStateSchema = z.enum(POLL_STATES);
export type PollState = z.infer<typeof PollStateSchema>;

const Count = z.int().min(0);
const CountsSchema = z.record(z.string(), Count);
const OptionSchema = z.strictObject({ id: z.string(), label: z.string() });

/** Member ids and option ids: 1–64 visible characters, no spaces. */
const IdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._:-]+$/, 'must be 1-64 letters, digits or . _ : -');

// ---------------------------------------------------------------- HTTP

/** `POST /polls/:id/votes` body. The `Idempotency-Key` header is required too. */
export const VoteRequestSchema = z.strictObject({ member_id: IdSchema, option_id: IdSchema });
export type VoteRequest = z.infer<typeof VoteRequestSchema>;

/** `Idempotency-Key` header: 1–200 visible ASCII characters. */
export const IdempotencyKeySchema = z
  .string({ error: 'the Idempotency-Key header is required' })
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/, 'must be 1-200 visible ASCII characters');

/** 201 (and the 200 idempotent replay) of `POST /polls/:id/votes`. */
export const VoteAcceptedSchema = z.strictObject({
  vote_id: z.string(),
  poll_id: z.string(),
  member_id: z.string(),
  option_id: z.string(),
  /** live-sim seq vote-service had applied when it committed the vote (R-13). */
  accepted_at_seq: z.int().min(0),
});
export type VoteAccepted = z.infer<typeof VoteAcceptedSchema>;

/** `GET /polls/:id`. */
export const PollViewSchema = z.strictObject({
  id: z.string(),
  state: PollStateSchema,
  question: z.string(),
  options: z.array(OptionSchema),
  counts: CountsSchema,
  total: Count,
  /** Number of accepted votes for this poll; only ever goes up. */
  version: Count,
  applied_seq: z.int().min(0),
});
export type PollView = z.infer<typeof PollViewSchema>;

/** `GET /health`. */
export const HealthSchema = z.strictObject({
  status: z.literal('ok'),
  live_sim: z.enum(['connected', 'connecting']),
  applied_seq: z.int().min(0),
});
export type Health = z.infer<typeof HealthSchema>;

/** Every error response: `{ error, details? }`, plus `option_id` for already_voted. */
export const ErrorBodySchema = z.strictObject({
  error: z.string(),
  details: z.unknown().optional(),
  option_id: z.string().optional(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

// ---------------------------------------------------------------- WebSocket GET /live (sent)

export const PollTallySchema = z.strictObject({
  poll_id: z.string(),
  state: PollStateSchema,
  counts: CountsSchema,
  total: Count,
  version: Count,
});

/** First message on connect: every poll vote-service knows in this run. */
export const TallySnapshotMessageSchema = z.strictObject({
  type: z.literal('tally_snapshot'),
  polls: z.array(PollTallySchema),
});

/** A poll opened or closed. */
export const PollStateMessageSchema = z.strictObject({
  type: z.literal('poll_state'),
  poll_id: z.string(),
  state: PollStateSchema,
  version: Count,
});

/**
 * Counts after accepted votes, at most one per poll per event-loop turn.
 * `final: true` on the last one, sent when the poll closes. Clients drop a
 * tally whose version is lower than the one they have.
 */
export const TallyMessageSchema = z.strictObject({
  type: z.literal('tally'),
  poll_id: z.string(),
  counts: CountsSchema,
  total: Count,
  version: Count,
  final: z.literal(true).optional(),
});

export const VoteServiceMessageSchema = z.discriminatedUnion('type', [
  TallySnapshotMessageSchema,
  PollStateMessageSchema,
  TallyMessageSchema,
]);
export type TallySnapshotMessage = z.infer<typeof TallySnapshotMessageSchema>;
export type PollStateMessage = z.infer<typeof PollStateMessageSchema>;
export type TallyMessage = z.infer<typeof TallyMessageSchema>;
export type VoteServiceMessage = z.infer<typeof VoteServiceMessageSchema>;

// ---------------------------------------------------------------- live-sim (received)

/** live-sim run id: 1, 2, … (one per load or reset of a scenario). */
const RunSchema = z.int().min(1);
const SeqOrNull = z.int().min(1).nullable();

/** live-sim `GET /polls/:id`: configuration plus the poll's state in the current run. */
export const LiveSimPollConfigSchema = z.object({
  id: z.string(),
  question: z.string(),
  options: z.array(z.object({ id: z.string(), label: z.string() })),
  duration_ms: z.number().optional(),
  run: RunSchema,
  state: PollStateSchema,
  opened_at_ms: z.number().nullable().optional(),
  closed_at_ms: z.number().nullable().optional(),
  /** seq of the poll_open / poll_close event in this run, null if not emitted yet. */
  opened_seq: SeqOrNull,
  closed_seq: SeqOrNull,
});
export type LiveSimPollConfig = z.infer<typeof LiveSimPollConfigSchema>;

export const LiveSimEventSchema = z.object({
  id: z.string(),
  seq: z.int().min(1),
  at: z.number(),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
});

export const LiveSimSnapshotSchema = z.object({
  run: RunSchema,
  last_seq: z.int().min(0),
  poll: z.object({
    id: z.string().nullable(),
    question: z.string().nullable(),
    options: z.array(z.object({ id: z.string(), label: z.string() })),
    state: z.string(),
  }),
});

export const LiveSimMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('snapshot'),
    snapshot: LiveSimSnapshotSchema,
    reset: z.boolean().optional(),
  }),
  z.object({ type: z.literal('resumed'), from_seq: z.int().min(0), run: RunSchema }),
  z.object({ type: z.literal('event'), event: LiveSimEventSchema }),
]);
export type LiveSimMessage = z.infer<typeof LiveSimMessageSchema>;
export type LiveSimEventMessage = z.infer<typeof LiveSimEventSchema>;
export type LiveSimSnapshotMessage = z.infer<typeof LiveSimSnapshotSchema>;
