/**
 * What live-sim sends to clients, as zod schemas: the `GET /live` messages and
 * the HTTP responses clients read. They are built from the schemas the
 * scenario parser already uses (payloads, keys, teams, poll configs), so a
 * field has one definition. The type checks at the bottom tie each schema to
 * the TypeScript type the code really sends, so the two cannot drift apart
 * without a type error; test/unit/contract.test.ts parses real engine output
 * with them. Phase 5 turns them into JSON Schema contracts (contracts/).
 *
 * Sent by live-sim, so strict: exactly what live-sim promises.
 */
import { z } from 'zod';
import { CLOCK_MODES } from '../clock/clock';
import type { Clock } from '../clock/clock';
import { EventIdSchema, FlagNameSchema, KeySchema, PayloadSchemas } from '../domain/events';
import type { EventType, LiveEvent } from '../domain/events';
import { PERIODS, SNAPSHOT_POLL_STATES } from '../domain/state';
import { POLL_LIFECYCLES } from '../engine/engine';
import type { LiveSnapshot, PollStatus } from '../engine/engine';
import { PollConfigSchema, PollOptionSchema, TeamSchema } from '../scenario/schema';
import type { PollConfig } from '../scenario/schema';
import type { ErrorBody } from './errors';
import { CLOSE_SCENARIO_RESET } from './live-hub';
import type { LiveMessage } from './live-hub';

/**
 * A live-sim run: one per load or reset of a scenario. Wall-clock ms at the
 * load, or one above the last run (engine.ts), so it only goes up, also across
 * a restart of live-sim.
 */
const RunSchema = z.int().min(1);
/** Virtual ms. Whole numbers: the clocks only ever produce integers. */
const Ms = z.int().min(0);
const Count = z.int().min(0);

// ---------------------------------------------------------------- events

function eventSchema<T extends EventType>(type: T) {
  return z.strictObject({
    id: EventIdSchema,
    /** 1, 2, … within one run, no gaps. */
    seq: z.int().min(1),
    at: Ms,
    type: z.literal(type),
    payload: PayloadSchemas[type],
  });
}

/** One schema per event type, in EVENT_TYPES order. */
export const EventSchemas = {
  match_start: eventSchema('match_start'),
  goal: eventSchema('goal'),
  half_time: eventSchema('half_time'),
  match_resume: eventSchema('match_resume'),
  match_end: eventSchema('match_end'),
  ad_break_start: eventSchema('ad_break_start'),
  ad_break_end: eventSchema('ad_break_end'),
  poll_open: eventSchema('poll_open'),
  poll_close: eventSchema('poll_close'),
  flag_change: eventSchema('flag_change'),
} as const satisfies Record<EventType, z.ZodType>;

export const LiveEventSchema = z.discriminatedUnion('type', [
  EventSchemas.match_start,
  EventSchemas.goal,
  EventSchemas.half_time,
  EventSchemas.match_resume,
  EventSchemas.match_end,
  EventSchemas.ad_break_start,
  EventSchemas.ad_break_end,
  EventSchemas.poll_open,
  EventSchemas.poll_close,
  EventSchemas.flag_change,
]);

// ---------------------------------------------------------------- snapshot

export const LiveSnapshotSchema = z.strictObject({
  run: RunSchema,
  virtual_ms: Ms,
  last_seq: z.int().min(0),
  match: z.strictObject({
    home: TeamSchema,
    away: TeamSchema,
    score: z.strictObject({ home: Count, away: Count }),
    period: z.enum(PERIODS),
    match_clock_ms: Ms,
  }),
  ad_break: z.strictObject({
    active: z.boolean(),
    /** May be negative: an ad break that started before t+0. */
    started_at_ms: z.int().nullable(),
  }),
  poll: z.strictObject({
    id: KeySchema.nullable(),
    question: z.string().min(1).nullable(),
    options: z.array(PollOptionSchema),
    state: z.enum(SNAPSHOT_POLL_STATES),
    opened_at_ms: Ms.nullable(),
    closes_at_ms: Ms.nullable(),
  }),
  flags: z.record(FlagNameSchema, z.boolean()),
});

// ---------------------------------------------------------------- GET /live messages

/** First message without `since`, and with `reset: true` when the client's run is not the current one. */
export const SnapshotMessageSchema = z.strictObject({
  type: z.literal('snapshot'),
  snapshot: LiveSnapshotSchema,
  reset: z.literal(true).optional(),
});

/** First message of a resume on the same run; the missed events follow. */
export const ResumedMessageSchema = z.strictObject({
  type: z.literal('resumed'),
  from_seq: z.int().min(0),
  run: RunSchema,
});

export const EventMessageSchema = z.strictObject({
  type: z.literal('event'),
  event: LiveEventSchema,
});

export const LiveMessageSchema = z.discriminatedUnion('type', [
  SnapshotMessageSchema,
  ResumedMessageSchema,
  EventMessageSchema,
]);

/** Custom close codes on `GET /live`. 4001: a scenario was loaded or reset (a new run). */
export const LiveCloseCodeSchema = z.literal(CLOSE_SCENARIO_RESET);

// ---------------------------------------------------------------- HTTP responses

/** `GET /polls`: every poll the scenario declares, before its poll_open. */
export const PollsResponseSchema = z.strictObject({ polls: z.array(PollConfigSchema) });

/** `GET /polls/:id`: configuration plus state in the current run. */
export const PollStatusSchema = PollConfigSchema.extend({
  run: RunSchema,
  state: z.enum(POLL_LIFECYCLES),
  opened_at_ms: Ms.nullable(),
  closed_at_ms: Ms.nullable(),
  opened_seq: z.int().min(1).nullable(),
  closed_seq: z.int().min(1).nullable(),
});

/** `GET /time`. */
export const TimeResponseSchema = z.strictObject({
  virtual_ms: Ms,
  running: z.boolean(),
  mode: z.enum(CLOCK_MODES),
});

/** Every error response. */
export const ErrorBodySchema = z.strictObject({
  error: z.string(),
  details: z.unknown().optional(),
});

// ---------------------------------------------------------------- schema = type

/** true when A and B are assignable both ways (a renamed or missing required field fails). */
type SameShape<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Holds<T extends true> = T;

export type WireTypeChecks = [
  Holds<SameShape<z.output<typeof LiveEventSchema>, LiveEvent>>,
  Holds<SameShape<z.output<typeof LiveSnapshotSchema>, LiveSnapshot>>,
  Holds<SameShape<z.output<typeof LiveMessageSchema>, LiveMessage>>,
  Holds<SameShape<z.output<typeof PollStatusSchema>, PollStatus>>,
  Holds<SameShape<z.output<typeof PollsResponseSchema>, { polls: PollConfig[] }>>,
  Holds<
    SameShape<
      z.output<typeof TimeResponseSchema>,
      { virtual_ms: number; running: boolean; mode: Clock['mode'] }
    >
  >,
  Holds<SameShape<z.output<typeof ErrorBodySchema>, ErrorBody>>,
];
