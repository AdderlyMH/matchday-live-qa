/**
 * Validates scenario files against test-plan/FORMAT.md and the repo: risk ids
 * from the risk register, live-sim scenario files, live-sim event types and
 * the shared element ids. Every problem names the file and the field.
 */
import path from 'node:path';
import { z } from 'zod';
import type { PlanContext } from './context';
import { PLATFORMS, PRIORITIES } from './types';
import type { Problem, Scenario } from './types';
import { issuesToProblems, readYaml } from './zod-issues';

/** live-sim's event types (live-sim/src/domain/events.ts; a test keeps the two equal). */
export const KNOWN_EVENT_TYPES: ReadonlySet<string> = new Set([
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
]);

/**
 * Actions a test performs (FORMAT.md, "Actions"). Member actions: launch,
 * press, vote, background, foreground, disconnect and reconnect (the member's
 * network). Test controls: the control APIs, and holding the member's vote
 * requests on the client side.
 */
const SIMPLE_ACTIONS = [
  'launch',
  'disconnect',
  'reconnect',
  'background',
  'foreground',
  'hold_vote_requests',
  'release_vote_requests',
] as const;
const KEYS = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'OK', 'BACK'] as const;
const CONTROLS = ['fail_next', 'inject_disconnect', 'inject_duplicate'] as const;

const ActionSchema = z.union(
  [
    z.enum(SIMPLE_ACTIONS),
    z.strictObject({ press: z.enum(KEYS) }),
    z.strictObject({ vote: z.string().min(1) }),
    z.strictObject({ control: z.enum(CONTROLS) }),
  ],
  {
    error: `must be one of ${SIMPLE_ACTIONS.join(', ')}, { press: ${KEYS.join('|')} }, { vote: <option id> } or { control: ${CONTROLS.join('|')} }`,
  },
);

const ID_PATTERN = /^[A-Z]{2,6}-\d{3}$/;
/** live-sim's flag names: dotted lowercase words (live-sim/src/domain/events.ts). */
const FLAG_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
const AT_PATTERN = /^t([+-])(\d+)ms$/;

/**
 * Signed virtual ms of `at`, or null if it is not valid. zod 4 still runs the
 * steps-array check when one step's `at` failed its pattern, so this must
 * not assume a valid value.
 */
function atMs(at: unknown): number | null {
  const match = typeof at === 'string' ? AT_PATTERN.exec(at) : null;
  if (!match) return null;
  return (match[1] === '-' ? -1 : 1) * Number(match[2]);
}

function scenarioSchema(ctx: PlanContext) {
  const Step = z
    .strictObject({
      at: z
        .string()
        .regex(
          AT_PATTERN,
          'must be t+<n>ms, for example t+1500ms (t-<n>ms only before the show starts)',
        ),
      event: z
        .string()
        .superRefine((type, c) => {
          if (!KNOWN_EVENT_TYPES.has(type)) {
            c.addIssue({ code: 'custom', message: `unknown live-sim event type ${type}` });
          }
        })
        .optional(),
      action: ActionSchema.optional(),
      payload: z.record(z.string(), z.unknown()).optional(),
      order: z.enum(['as_listed', 'both']).optional(),
      expect: z
        .array(z.string().trim().min(1, 'an expected result must not be empty'))
        .min(1, 'list at least one expected result'),
    })
    .superRefine((step, c) => {
      if ((step.event === undefined) === (step.action === undefined)) {
        c.addIssue({ code: 'custom', message: 'exactly one of event or action per step' });
      }
    });

  return z
    .strictObject({
      id: z
        .string()
        .regex(
          ID_PATTERN,
          'must be 2-6 capital letters, a hyphen and three digits, for example VOTE-003',
        ),
      title: z.string().trim().min(1),
      feature: z.string().trim().min(1),
      priority: z.enum(PRIORITIES),
      risks: z
        .array(
          z.string().superRefine((id, c) => {
            if (!ctx.riskIds.has(id)) {
              c.addIssue({
                code: 'custom',
                message: `unknown risk ${id} (not in docs/risk-register.md)`,
              });
            }
          }),
        )
        .min(1, 'list at least one risk id'),
      platforms: z
        .array(z.enum(PLATFORMS))
        .min(1)
        .superRefine((list, c) => {
          const twice = list.find((p, i) => list.indexOf(p) !== i);
          if (twice) c.addIssue({ code: 'custom', message: `${twice} is listed twice` });
        }),
      live_sim_scenario: z.string().superRefine((file, c) => {
        if (!ctx.liveSimScenarios.has(file)) {
          c.addIssue({ code: 'custom', message: `live-sim/scenarios/${file} does not exist` });
        }
      }),
      /** Flags the scenario also runs with, on: migration parity runs (FORMAT.md). */
      parity_flags: z
        .array(
          z
            .string()
            .regex(
              FLAG_PATTERN,
              'must be a flag name: dotted lowercase words, for example overlay.v2',
            ),
        )
        .min(1, 'list at least one flag, or leave the field out')
        .superRefine((list, c) => {
          const twice = list.find((f, i) => list.indexOf(f) !== i);
          if (twice) c.addIssue({ code: 'custom', message: `${twice} is listed twice` });
        })
        .optional(),
      /** Platforms on which the parity runs are required (FORMAT.md, "Parity runs"); absent: optional everywhere. */
      parity_platforms: z
        .array(z.enum(PLATFORMS))
        .min(1, 'list at least one platform, or leave the field out')
        .superRefine((list, c) => {
          const twice = list.find((p, i) => list.indexOf(p) !== i);
          if (twice) c.addIssue({ code: 'custom', message: `${twice} is listed twice` });
        })
        .optional(),
      /** Platforms the scenario will target from a later phase, not in platforms yet: platform -> phase, for example { android: 7B }. */
      planned: z.partialRecord(z.enum(PLATFORMS), z.string().trim().min(1)).optional(),
      preconditions: z.array(z.string()).optional(),
      steps: z
        .array(Step)
        .min(1, 'list at least one step')
        .superRefine((steps, c) => {
          let started = false;
          let previous: { at: string; ms: number } | null = null;
          steps.forEach((step, i) => {
            const ms = atMs(step.at);
            if (ms === null) return; // reported by the at pattern
            if (ms >= 0) started = true;
            else if (started) {
              c.addIssue({
                code: 'custom',
                path: [i, 'at'],
                message: 't-<n>ms is only for steps before t+0ms',
              });
              return;
            }
            if (previous !== null && ms < previous.ms) {
              c.addIssue({
                code: 'custom',
                path: [i, 'at'],
                message: `steps must be in time order (${step.at} comes after ${previous.at})`,
              });
            }
            previous = { at: step.at, ms };
          });
        }),
      notes: z.string().optional(),
    })
    .superRefine((s, c) => {
      // A parity run turns the flag on at load: the live-sim scenario must declare it.
      const declared = ctx.liveSimScenarios.get(s.live_sim_scenario)?.flags ?? [];
      (s.parity_flags ?? []).forEach((flag, i) => {
        if (!FLAG_PATTERN.test(flag)) return; // reported by the name pattern
        if (ctx.liveSimScenarios.has(s.live_sim_scenario) && !declared.includes(flag)) {
          c.addIssue({
            code: 'custom',
            path: ['parity_flags', i],
            message: `${s.live_sim_scenario} does not declare the flag ${flag}`,
          });
        }
      });
      if (s.parity_platforms && !s.parity_flags) {
        c.addIssue({
          code: 'custom',
          path: ['parity_platforms'],
          message: 'needs parity_flags (which flags run on these platforms?)',
        });
      }
      (s.parity_platforms ?? []).forEach((platform, i) => {
        if (!s.platforms.includes(platform)) {
          c.addIssue({
            code: 'custom',
            path: ['parity_platforms', i],
            message: `${platform} is not in platforms`,
          });
        }
      });
      for (const platform of Object.keys(s.planned ?? {}) as (typeof PLATFORMS)[number][]) {
        if (s.platforms.includes(platform)) {
          c.addIssue({
            code: 'custom',
            path: ['planned', platform],
            message: `${platform} is in platforms too: a platform is listed or planned, not both`,
          });
        }
      }
    });
}

/** Element-id-looking words: a known area prefix and a hyphen, or announcer. */
const ELEMENT_LIKE =
  /(?<![A-Za-z0-9_-])(?:(?:poll|feed|ad|score|match|player|connection|app)-[a-z0-9*-]*[a-z0-9*]|announcer[a-z0-9-]*)/g;

function isKnownElementId(token: string, elementIds: readonly string[]): boolean {
  return elementIds.some((id) => {
    const keyed = id.indexOf('--<');
    if (keyed < 0) return token === id;
    const prefix = id.slice(0, keyed + 2);
    return token.startsWith(prefix) && token.length > prefix.length;
  });
}

/**
 * Words in `text` that look like element ids but are not in element-ids.md
 * (each once, in order). `domainKeys` (poll ids such as poll-1) look like ids
 * but are data, and are ignored.
 */
export function findUnknownElementIds(
  text: string,
  elementIds: readonly string[],
  domainKeys: readonly string[],
): string[] {
  const unknown: string[] = [];
  for (const [token] of text.matchAll(ELEMENT_LIKE)) {
    if (domainKeys.includes(token) || isKnownElementId(token, elementIds)) continue;
    if (!unknown.includes(token)) unknown.push(token);
  }
  return unknown;
}

export interface ScenarioFile {
  /** File name, for example VOTE-003.yaml. */
  file: string;
  text: string;
}

export function validateScenarioFiles(
  files: readonly ScenarioFile[],
  ctx: PlanContext,
): { scenarios: Scenario[]; problems: Problem[] } {
  const schema = scenarioSchema(ctx);
  const scenarios: Scenario[] = [];
  const problems: Problem[] = [];
  const seen = new Map<string, number>();

  for (const { file, text } of files) {
    const yaml = readYaml(text, file, 'invalid-scenario');
    if (!yaml.ok) {
      problems.push(yaml.problem);
      continue;
    }
    const parsed = schema.safeParse(yaml.value);
    if (!parsed.success) {
      problems.push(...issuesToProblems(file, parsed.error.issues, 'invalid-scenario'));
      continue;
    }
    const data = parsed.data;
    const expected = path.basename(file, '.yaml');
    if (data.id !== expected) {
      problems.push({
        level: 'error',
        code: 'invalid-scenario',
        file,
        message: `${file}: id: ${data.id} must equal the file name (${expected})`,
      });
      continue;
    }
    seen.set(data.id, (seen.get(data.id) ?? 0) + 1);
    if (seen.get(data.id) === 2) {
      problems.push({
        level: 'error',
        code: 'invalid-scenario',
        file,
        message: `${file}: id: ${data.id} is used by more than one file`,
      });
    }
    if (seen.get(data.id)! > 1) continue;

    const pollIds = ctx.liveSimScenarios.get(data.live_sim_scenario)?.pollIds ?? [];
    data.steps.forEach((step, i) => {
      step.expect.forEach((line, j) => {
        for (const token of findUnknownElementIds(line, ctx.elementIds, pollIds)) {
          problems.push({
            level: 'warning',
            code: 'unknown-element-id',
            file,
            message: `${file}: steps[${i}].expect[${j}]: ${token} is not in test-plan/element-ids.md`,
          });
        }
      });
    });

    scenarios.push({
      id: data.id,
      title: data.title,
      priority: data.priority,
      risks: data.risks,
      platforms: data.platforms,
      orderBoth: data.steps.some((s) => s.order === 'both'),
      parityFlags: data.parity_flags ?? [],
      ...(data.parity_platforms ? { parityPlatforms: data.parity_platforms } : {}),
      planned: data.planned ?? {},
      file,
    });
  }
  // A duplicated id cannot be trusted in either file.
  const duplicated = new Set([...seen].filter(([, n]) => n > 1).map(([id]) => id));
  return { scenarios: scenarios.filter((s) => !duplicated.has(s.id)), problems };
}
