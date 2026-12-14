/**
 * test-plan/plan-check.config.yaml and test-plan/quarantine.yaml.
 */
import { z } from 'zod';
import { PLATFORMS } from './types';
import type { Problem, Scenario } from './types';
import { issuesToProblems, readYaml } from './zod-issues';

const ConfigSchema = z.strictObject({
  /** Platforms whose JUnit reports must exist and are checked now. The others are "planned". */
  active_platforms: z
    .array(z.enum(PLATFORMS))
    .min(1, 'list at least one active platform')
    .superRefine((list, c) => {
      const twice = list.find((p, i) => list.indexOf(p) !== i);
      if (twice) c.addIssue({ code: 'custom', message: `${twice} is listed twice` });
    }),
  /** Folder with one subfolder of JUnit XML per platform, relative to the repo root. */
  reports_dir: z.string().trim().min(1),
});
export type PlanCheckConfig = z.infer<typeof ConfigSchema>;

export function parseConfig(
  text: string,
  file: string,
): { config: PlanCheckConfig | null; problems: Problem[] } {
  const yaml = readYaml(text, file, 'invalid-config');
  if (!yaml.ok) return { config: null, problems: [yaml.problem] };
  const parsed = ConfigSchema.safeParse(yaml.value);
  if (!parsed.success) {
    return {
      config: null,
      problems: issuesToProblems(file, parsed.error.issues, 'invalid-config'),
    };
  }
  return { config: parsed.data, problems: [] };
}

const DATE_MESSAGE = 'every quarantine entry needs an expiry date (YYYY-MM-DD)';

/** A real calendar day written YYYY-MM-DD. YAML 1.1 readers may give a Date: accept that too. */
const DateSchema = z.preprocess(
  (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : value),
  z
    .string({ error: DATE_MESSAGE })
    .regex(/^\d{4}-\d{2}-\d{2}$/, DATE_MESSAGE)
    .refine((day) => {
      const date = new Date(`${day}T00:00:00Z`);
      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
    }, DATE_MESSAGE),
);

function required(message: string) {
  return z.string({ error: message }).trim().min(1, message);
}

const QuarantineEntrySchema = z.strictObject({
  scenario: required('every quarantine entry needs a scenario id'),
  platform: z.enum(PLATFORMS),
  owner: required('every quarantine entry needs an owner'),
  expires: DateSchema,
  issue: required('every quarantine entry needs an issue'),
});
export type QuarantineEntry = z.infer<typeof QuarantineEntrySchema>;

export function parseQuarantine(
  text: string,
  file: string,
): { entries: QuarantineEntry[]; problems: Problem[] } {
  const yaml = readYaml(text, file, 'invalid-quarantine');
  if (!yaml.ok) return { entries: [], problems: [yaml.problem] };
  const list = z
    .array(z.unknown(), { error: 'must be a list of quarantine entries' })
    .safeParse(yaml.value ?? []);
  if (!list.success) {
    return {
      entries: [],
      problems: issuesToProblems(file, list.error.issues, 'invalid-quarantine'),
    };
  }
  const entries: QuarantineEntry[] = [];
  const problems: Problem[] = [];
  list.data.forEach((raw, i) => {
    const entry = QuarantineEntrySchema.safeParse(raw);
    if (entry.success) entries.push(entry.data);
    else problems.push(...issuesToProblems(file, entry.error.issues, 'invalid-quarantine', [i]));
  });
  return { entries, problems };
}

/**
 * The entries that quarantine a cell today. Errors: an unknown scenario, an
 * expired entry (valid through its expiry day, UTC), a P0 quarantined on every
 * platform it lists. Warning: a platform the scenario does not list.
 */
export function checkQuarantine(
  entries: readonly QuarantineEntry[],
  scenarios: readonly Scenario[],
  today: string,
  file: string,
): { active: QuarantineEntry[]; problems: Problem[] } {
  const active: QuarantineEntry[] = [];
  const problems: Problem[] = [];
  entries.forEach((entry, i) => {
    const scenario = scenarios.find((s) => s.id === entry.scenario);
    const where = `${file}: [${i}]`;
    if (!scenario) {
      problems.push({
        level: 'error',
        code: 'quarantine-unknown-scenario',
        file,
        message: `${where}: quarantine names ${entry.scenario}, which is not a scenario in test-plan/scenarios`,
      });
      return;
    }
    if (today > entry.expires) {
      problems.push({
        level: 'error',
        code: 'quarantine-expired',
        file,
        message: `${where}: quarantine of ${entry.scenario} on ${entry.platform} expired on ${entry.expires} (owner ${entry.owner}, issue ${entry.issue})`,
      });
      return;
    }
    if (!scenario.platforms.includes(entry.platform)) {
      problems.push({
        level: 'warning',
        code: 'quarantine-unlisted-platform',
        file,
        message: `${where}: ${entry.scenario} does not list ${entry.platform}; the entry has no effect`,
      });
    }
    active.push(entry);
  });

  for (const scenario of scenarios) {
    if (scenario.priority !== 'P0') continue;
    const everywhere = scenario.platforms.every((p) =>
      active.some((e) => e.scenario === scenario.id && e.platform === p),
    );
    if (everywhere) {
      problems.push({
        level: 'error',
        code: 'p0-quarantined-everywhere',
        file,
        message: `${file}: P0 scenario ${scenario.id} is quarantined on every platform it lists (${scenario.platforms.join(', ')})`,
      });
    }
  }
  return { active, problems };
}
