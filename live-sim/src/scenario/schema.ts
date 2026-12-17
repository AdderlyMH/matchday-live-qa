import { z } from 'zod';
import { EVENT_TYPES, FlagNameSchema, KeySchema, PayloadSchemas } from '../domain/events';
import type { EventType } from '../domain/events';
import { PERIODS } from '../domain/state';

export const TeamSchema = z.strictObject({
  id: KeySchema,
  name: z.string().min(1),
  short_name: z.string().min(2).max(4),
});

export const PollOptionSchema = z.strictObject({ id: KeySchema, label: z.string().min(1) });

export const PollConfigSchema = z.strictObject({
  id: KeySchema,
  question: z.string().min(1),
  options: z.array(PollOptionSchema).min(2).max(6),
  /** How long the poll is meant to stay open; drives `closes_at_ms` in the snapshot. */
  duration_ms: z.int().positive(),
});

const InitialSchema = z.strictObject({
  ad_break: z
    .strictObject({ active: z.boolean(), started_at_ms: z.int().max(0).nullable() })
    .optional(),
  match: z
    .strictObject({
      period: z.enum(PERIODS).optional(),
      score: z.strictObject({ home: z.int().min(0), away: z.int().min(0) }).optional(),
      match_clock_ms: z.int().min(0).optional(),
    })
    .optional(),
});

/** Virtual ms relative to scenario start. Same-tick entries keep their listed order. */
const AtSchema = z.int().min(0).max(86_400_000);

/** An entry whose payload may be left out (it defaults to `{}`). */
function bare<T extends EventType>(type: T) {
  return z.strictObject({
    at: AtSchema,
    type: z.literal(type),
    payload: z.strictObject({}).default({}),
  });
}

/** An entry with a required payload. */
function withPayload<T extends 'goal' | 'poll_open' | 'poll_close' | 'flag_change'>(type: T) {
  return z.strictObject({ at: AtSchema, type: z.literal(type), payload: PayloadSchemas[type] });
}

const TimelineEntrySchema = z.discriminatedUnion(
  'type',
  [
    bare('match_start'),
    withPayload('goal'),
    bare('half_time'),
    bare('match_resume'),
    bare('match_end'),
    bare('ad_break_start'),
    bare('ad_break_end'),
    withPayload('poll_open'),
    withPayload('poll_close'),
    withPayload('flag_change'),
  ],
  { error: () => `type must be one of: ${EVENT_TYPES.join(', ')}` },
);

export const ScenarioSchema = z
  .strictObject({
    name: KeySchema,
    description: z.string().min(1),
    teams: z.strictObject({ home: TeamSchema, away: TeamSchema }),
    polls: z.array(PollConfigSchema).default([]),
    flags: z.record(FlagNameSchema, z.boolean()).default({}),
    initial: InitialSchema.default({}),
    timeline: z.array(TimelineEntrySchema).min(1),
  })
  .superRefine((s, ctx) => {
    if (s.teams.home.id === s.teams.away.id) {
      ctx.addIssue({
        code: 'custom',
        path: ['teams', 'away', 'id'],
        message: `must differ from teams.home.id (${s.teams.home.id})`,
      });
    }

    const pollIds = new Set<string>();
    s.polls.forEach((poll, i) => {
      if (pollIds.has(poll.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['polls', i, 'id'],
          message: `duplicate poll id ${poll.id}`,
        });
      }
      pollIds.add(poll.id);
      const optionIds = new Set<string>();
      poll.options.forEach((option, j) => {
        if (optionIds.has(option.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['polls', i, 'options', j, 'id'],
            message: `duplicate option id ${option.id} in poll ${poll.id}`,
          });
        }
        optionIds.add(option.id);
      });
    });

    s.timeline.forEach((entry, i) => {
      const previous = s.timeline[i - 1];
      if (previous && entry.at < previous.at) {
        ctx.addIssue({
          code: 'custom',
          path: ['timeline', i, 'at'],
          message: `timeline must be in time order: ${entry.at} comes after ${previous.at} (timeline[${i - 1}].at)`,
        });
      }
      if (
        (entry.type === 'poll_open' || entry.type === 'poll_close') &&
        !pollIds.has(entry.payload.poll_id)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['timeline', i, 'payload', 'poll_id'],
          message: `unknown poll ${entry.payload.poll_id}; declare it under polls`,
        });
      }
      if (entry.type === 'flag_change' && !(entry.payload.name in s.flags)) {
        ctx.addIssue({
          code: 'custom',
          path: ['timeline', i, 'payload', 'name'],
          message: `unknown flag ${entry.payload.name}; declare it under flags`,
        });
      }
    });
  });

export type Scenario = z.output<typeof ScenarioSchema>;
export type Team = Scenario['teams']['home'];
export type PollConfig = Scenario['polls'][number];
