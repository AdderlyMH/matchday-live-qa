import { z } from 'zod';

/** Every event type live-sim can emit. */
export const EVENT_TYPES = [
  'match_start',
  'goal',
  'half_time',
  'match_resume',
  'match_end',
  'ad_break_start',
  'ad_break_end',
  'poll_open',
  'poll_close',
  'flag_change',
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

/** Flag names are dotted lowercase words, for example `polls.enabled` or `overlay.v2`. */
export const FLAG_NAME_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
export const FlagNameSchema = z
  .string()
  .regex(FLAG_NAME_PATTERN, 'must be dotted lowercase words, for example polls.enabled');

/** Poll ids, option ids and team ids are lowercase kebab-case keys. */
export const KeySchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be lowercase kebab-case, for example poll-1');

/** Event ids are derived from seq: `evt-0001`, `evt-0002`, … (see `eventId`). */
export const EventIdSchema = z
  .string()
  .regex(/^evt-\d{4,}$/, 'must be an event id, for example evt-0001');

const Empty = z.strictObject({});

/** Payload schema per event type. Unknown payload fields are rejected. */
export const PayloadSchemas = {
  match_start: Empty,
  goal: z.strictObject({
    team: z.enum(['home', 'away']),
    scorer: z.string().min(1).optional(),
  }),
  half_time: Empty,
  match_resume: Empty,
  match_end: Empty,
  ad_break_start: Empty,
  ad_break_end: Empty,
  poll_open: z.strictObject({ poll_id: KeySchema }),
  poll_close: z.strictObject({ poll_id: KeySchema }),
  flag_change: z.strictObject({ name: FlagNameSchema, enabled: z.boolean() }),
} as const satisfies Record<EventType, z.ZodType>;

export type PayloadOf<T extends EventType> = z.infer<(typeof PayloadSchemas)[T]>;

/** An event as written in a scenario timeline, before it is given an id and seq. */
export type TimelineEntry = {
  [T in EventType]: { at: number; type: T; payload: PayloadOf<T> };
}[EventType];

/**
 * The envelope sent to clients. `seq` is strictly increasing with no gaps
 * within one run; `id` is derived from `seq`, so it is stable across replays.
 */
export type LiveEvent = {
  [T in EventType]: { id: string; seq: number; at: number; type: T; payload: PayloadOf<T> };
}[EventType];

export function eventId(seq: number): string {
  return `evt-${String(seq).padStart(4, '0')}`;
}

export function envelope(seq: number, entry: TimelineEntry): LiveEvent {
  return { id: eventId(seq), seq, ...entry };
}
