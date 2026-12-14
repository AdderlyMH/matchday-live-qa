/**
 * Everything tv-web receives, as zod schemas: live-sim WebSocket messages and
 * HTTP responses, vote-service WebSocket messages and vote responses.
 *
 * Parsing is loose on purpose (risk R-08): unknown fields are dropped, unknown
 * message types and event types are ignored, and nothing here ever throws. A
 * message that cannot be read is `null`, and the caller skips it.
 */
import { z } from 'zod';

// ---------------------------------------------------------------- shared

const OptionSchema = z.object({ id: z.string(), label: z.string() });
const TeamSchema = z.object({ id: z.string(), name: z.string(), short_name: z.string() });
const Count = z.int().min(0);
const CountsSchema = z.record(z.string(), Count);

/** Keeps only boolean values: a flag with a new value type does not break the snapshot. */
const FlagsSchema = z
  .record(z.string(), z.unknown())
  .transform((flags) =>
    Object.fromEntries(
      Object.entries(flags).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'),
    ),
  );

function parseJson(data: unknown): unknown {
  if (typeof data !== 'string') return undefined;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return undefined;
  }
}

function parseWith<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}

// ---------------------------------------------------------------- live-sim WebSocket

/** An event envelope. `type` is any string: unknown types still carry a seq the client must count. */
export const LiveEventSchema = z.object({
  id: z.string(),
  seq: z.int().min(1),
  at: z.number(),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type LiveEvent = z.infer<typeof LiveEventSchema>;

export const SnapshotSchema = z.object({
  run: z.int().min(1),
  virtual_ms: z.number(),
  last_seq: z.int().min(0),
  match: z.object({
    home: TeamSchema,
    away: TeamSchema,
    score: z.object({ home: Count, away: Count }),
    /** Known: pre_match, first_half, half_time, second_half, full_time. New values are shown as they are. */
    period: z.string(),
    match_clock_ms: z.number(),
  }),
  ad_break: z.object({
    active: z.boolean(),
    started_at_ms: z.number().nullable().default(null),
  }),
  poll: z.object({
    id: z.string().nullable(),
    question: z.string().nullable(),
    options: z.array(OptionSchema),
    /** Known: none, open, closed. */
    state: z.string(),
    opened_at_ms: z.number().nullable().default(null),
    closes_at_ms: z.number().nullable().default(null),
  }),
  flags: FlagsSchema.default({}),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

const LiveMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('snapshot'),
    snapshot: SnapshotSchema,
    reset: z.boolean().default(false),
  }),
  z.object({ type: z.literal('resumed'), from_seq: z.int().min(0), run: z.int().min(1) }),
  z.object({ type: z.literal('event'), event: LiveEventSchema }),
]);
export type LiveMessage = z.infer<typeof LiveMessageSchema>;

/** Parses one live-sim message (JSON text). Unknown or broken messages are `null`. */
export function parseLiveMessage(data: unknown): LiveMessage | null {
  return parseWith(LiveMessageSchema, parseJson(data));
}

// ---------------------------------------------------------------- known event types

const PollPayload = z.object({ poll_id: z.string() });

const KnownEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('match_start') }),
  z.object({ type: z.literal('half_time') }),
  z.object({ type: z.literal('match_resume') }),
  z.object({ type: z.literal('match_end') }),
  z.object({ type: z.literal('ad_break_start') }),
  z.object({ type: z.literal('ad_break_end') }),
  z.object({
    type: z.literal('goal'),
    payload: z.object({ team: z.enum(['home', 'away']), scorer: z.string().optional() }),
  }),
  z.object({ type: z.literal('poll_open'), payload: PollPayload }),
  z.object({ type: z.literal('poll_close'), payload: PollPayload }),
  z.object({
    type: z.literal('flag_change'),
    payload: z.object({ name: z.string(), enabled: z.boolean() }),
  }),
]);
/** An event of a type the client applies, with its payload typed. */
export type KnownEvent = Omit<LiveEvent, 'type' | 'payload'> &
  (
    | {
        type:
          | 'match_start'
          | 'half_time'
          | 'match_resume'
          | 'match_end'
          | 'ad_break_start'
          | 'ad_break_end';
        payload: Record<string, unknown>;
      }
    | { type: 'goal'; payload: { team: 'home' | 'away'; scorer?: string | undefined } }
    | { type: 'poll_open' | 'poll_close'; payload: { poll_id: string } }
    | { type: 'flag_change'; payload: { name: string; enabled: boolean } }
  );

/** Types an event the client knows how to apply; `null` for unknown types or bad payloads (R-08). */
export function toKnownEvent(event: LiveEvent): KnownEvent | null {
  const body = parseWith(KnownEventSchema, { type: event.type, payload: event.payload });
  if (!body) return null;
  return { ...event, payload: 'payload' in body ? body.payload : event.payload } as KnownEvent;
}

// ---------------------------------------------------------------- live-sim HTTP

const PollConfigSchema = z.object({
  id: z.string(),
  question: z.string(),
  options: z.array(OptionSchema).min(1),
  duration_ms: z.number().positive(),
});
export type PollConfigWire = z.infer<typeof PollConfigSchema>;

/** `GET /polls`. A poll that does not parse is left out; a body that is not a list is `null`. */
export function parsePollsResponse(body: unknown): PollConfigWire[] | null {
  const list = parseWith(z.object({ polls: z.array(z.unknown()) }), body);
  if (!list) return null;
  return list.polls.flatMap((p) => parseWith(PollConfigSchema, p) ?? []);
}

const TimeResponseSchema = z.object({
  virtual_ms: z.number(),
  running: z.boolean(),
  mode: z.string(),
});
export type TimeResponse = z.infer<typeof TimeResponseSchema>;

/** `GET /time`. */
export function parseTimeResponse(body: unknown): TimeResponse | null {
  return parseWith(TimeResponseSchema, body);
}

// ---------------------------------------------------------------- vote-service

const PollTallySchema = z.object({
  poll_id: z.string(),
  state: z.string(),
  counts: CountsSchema,
  total: Count,
  version: Count,
});

const VoteMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tally_snapshot'), polls: z.array(PollTallySchema) }),
  z.object({
    type: z.literal('poll_state'),
    poll_id: z.string(),
    state: z.string(),
    version: Count,
  }),
  z.object({
    type: z.literal('tally'),
    poll_id: z.string(),
    counts: CountsSchema,
    total: Count,
    version: Count,
    final: z.boolean().optional(),
  }),
]);
export type VoteMessage = z.infer<typeof VoteMessageSchema>;

/** Parses one vote-service message (JSON text). Unknown or broken messages are `null`. */
export function parseVoteMessage(data: unknown): VoteMessage | null {
  return parseWith(VoteMessageSchema, parseJson(data));
}

const VoteAcceptedSchema = z.object({
  vote_id: z.string(),
  poll_id: z.string(),
  member_id: z.string(),
  option_id: z.string(),
  accepted_at_seq: z.int().min(0),
});
export type VoteAccepted = z.infer<typeof VoteAcceptedSchema>;

/** 201 and the 200 idempotent replay of `POST /polls/:id/votes`. */
export function parseVoteAccepted(body: unknown): VoteAccepted | null {
  return parseWith(VoteAcceptedSchema, body);
}

const ErrorBodySchema = z.object({ error: z.string(), option_id: z.string().optional() });
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

/** Every vote-service error: `{ error, option_id? }`. */
export function parseErrorBody(body: unknown): ErrorBody | null {
  return parseWith(ErrorBodySchema, body);
}
