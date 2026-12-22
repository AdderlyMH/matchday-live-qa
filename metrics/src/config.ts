import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import { LABELS, PLATFORMS, SUSPECTED_LABELS } from './types';

function compiles(field: string) {
  return (value: string, ctx: z.RefinementCtx): void => {
    try {
      new RegExp(value, 'i');
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: `${field}: ${(error as Error).message}` });
    }
  };
}

const pattern = (field: string) => z.string().min(1).superRefine(compiles(field));
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a YYYY-MM-DD date');

// ---------- classification.yaml ----------

const ruleSchema = z.object({
  id: z.string().min(1),
  label: z.enum(SUSPECTED_LABELS, {
    message: 'label must be test, environment or infra (product is never suspected)',
  }),
  reason: z.string().min(1),
  match: z
    .object({
      kind: z.enum(['test', 'job']).optional(),
      platform: z.enum(PLATFORMS).optional(),
      job: pattern('job').optional(),
      step: pattern('step').optional(),
      test: pattern('test').optional(),
      message: pattern('message').optional(),
      first_in_report: z.boolean().optional(),
    })
    .strict()
    .refine((m) => Object.keys(m).length > 0, 'a rule needs at least one match field'),
});
export type Rule = z.infer<typeof ruleSchema>;

// ---------- labels.yaml ----------

const labelSchema = z
  .object({
    run_id: z.number().int().positive().optional(),
    attempt: z.number().int().positive().optional(),
    pr: z.number().int().positive().optional(),
    from: day.optional(),
    to: day.optional(),
    platform: z.enum(PLATFORMS).optional(),
    test: pattern('test').optional(),
    job: pattern('job').optional(),
    message: pattern('message').optional(),
    label: z.enum(LABELS, { message: 'label must be product, test, environment or infra' }),
    who: z.string().min(1),
    note: z.string().min(1),
    ref: z.string().min(1),
  })
  .strict()
  .refine(
    (l) =>
      l.run_id !== undefined || l.pr !== undefined || (l.from !== undefined && l.to !== undefined),
    {
      message: 'an entry needs run_id, pr or from and to',
    },
  )
  .refine(
    (l) =>
      l.test !== undefined ||
      l.job !== undefined ||
      l.message !== undefined ||
      l.platform !== undefined,
    {
      message: 'an entry needs at least one of test, job, message or platform',
    },
  );
export type HumanLabel = z.infer<typeof labelSchema>;

// ---------- alerts.yaml ----------

export const METRICS = [
  'main_pass_rate',
  'test_flake_rate_max',
  'job_p95_growth',
  'unlabelled_failure_max_age_days',
  'chaos_consecutive_failures',
  'quarantine_expired',
] as const;
export type MetricName = (typeof METRICS)[number];

const alertSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9-]+$/, 'a kebab-case name'),
    metric: z.enum(METRICS, { message: `metric must be one of ${METRICS.join(', ')}` }),
    window: z.union([
      z.object({ runs: z.number().int().positive() }),
      z.object({ days: z.number().int().nonnegative() }),
    ]),
    op: z.enum(['<', '<=', '>', '>=']),
    threshold: z.number(),
    min_samples: z.number().int().nonnegative(),
    severity: z.enum(['high', 'medium']),
    description: z.string().min(1),
  })
  .strict();
export type AlertRule = z.infer<typeof alertSchema>;

// ---------- test-plan/quarantine.yaml ----------

const quarantineSchema = z.array(
  z.object({
    scenario: z.string(),
    platform: z.enum(PLATFORMS),
    owner: z.string(),
    expires: z.union([day, z.date().transform((d) => d.toISOString().slice(0, 10))]),
    issue: z.string(),
  }),
);
export type QuarantineEntry = z.infer<typeof quarantineSchema>[number];

function parseWith<T>(schema: z.ZodType<T>, text: string, what: string): T {
  const result = schema.safeParse(parse(text) ?? undefined);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`${what}: ${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'invalid'}`);
  }
  return result.data;
}

export const parseRules = (text: string): Rule[] =>
  parseWith(z.object({ rules: z.array(ruleSchema) }), text, 'classification.yaml').rules;
export const parseLabels = (text: string): HumanLabel[] =>
  parseWith(z.object({ labels: z.array(labelSchema) }), text, 'labels.yaml').labels;
export const parseAlerts = (text: string): AlertRule[] =>
  parseWith(z.object({ alerts: z.array(alertSchema) }), text, 'alerts.yaml').alerts;
export const parseQuarantine = (text: string): QuarantineEntry[] =>
  parseWith(quarantineSchema.default([]), text, 'quarantine.yaml');

const read = (path: string): string => readFileSync(path, 'utf8');
export const loadRules = (path: string): Rule[] => parseRules(read(path));
export const loadLabels = (path: string): HumanLabel[] => parseLabels(read(path));
export const loadAlerts = (path: string): AlertRule[] => parseAlerts(read(path));
export const loadQuarantine = (path: string): QuarantineEntry[] => parseQuarantine(read(path));
