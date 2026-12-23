import { z } from 'zod';

/** CLAUDE.md rule 6. A suspected label (classification.yaml) is never `product`. */
export const LABELS = ['product', 'test', 'environment', 'infra'] as const;
export type Label = (typeof LABELS)[number];
export const SUSPECTED_LABELS = ['test', 'environment', 'infra'] as const;
export type SuspectedLabel = (typeof SUSPECTED_LABELS)[number];

export const PLATFORMS = ['tv-web', 'android', 'ios'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const CI_SCHEMA = 'matchday.metrics.ci/1' as const;
export const CHAOS_SCHEMA = 'matchday.metrics.chaos/1' as const;

const isoTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T/, 'an ISO 8601 time');

export const stepSchema = z.object({
  name: z.string(),
  conclusion: z.string().nullable(),
  duration_s: z.number().nullable(),
});
export type StepRecord = z.infer<typeof stepSchema>;

export const jobSchema = z.object({
  name: z.string(),
  /** GitHub's conclusion: success, failure, cancelled, skipped, timed_out, ... (null: not finished). */
  conclusion: z.string().nullable(),
  /** The attempt the job actually ran in: lower than the record's attempt when "re-run failed jobs" carried it over. */
  ran_in_attempt: z.number().int().positive(),
  started_at: isoTime.nullable(),
  completed_at: isoTime.nullable(),
  duration_s: z.number().nullable(),
  /** The first step that failed (null when none, or when the job never got a runner). */
  failed_step: z.string().nullable(),
  steps: z.array(stepSchema),
  /** Failure annotations and matching log lines of a failed job, redacted and truncated. */
  messages: z.array(z.string()),
});
export type JobRecord = z.infer<typeof jobSchema>;

export const testSchema = z.object({
  platform: z.enum(PLATFORMS),
  scenario: z.string().nullable(),
  name: z.string(),
  classname: z.string(),
  /** 1-based position in the platform's report (XCTest and the Android runner run in report order). */
  index: z.number().int().positive(),
  result: z.enum(['passed', 'failed', 'skipped']),
  duration_s: z.number().nullable(),
  message: z.string().nullable(),
});
export type TestRecord = z.infer<typeof testSchema>;

/** Why a platform has or has no tests in this record. */
export const junitStatusSchema = z.enum([
  /** Read from the JUnit artifact. */
  'read',
  /** The job that writes it did not run in this attempt ("re-run failed jobs", or it never got a runner): its tests belong to the earlier attempt. */
  'carried',
  /** No artifact, or it held no XML. */
  'missing',
  /** The artifact held XML that could not be read. */
  'unreadable',
  /** Backfill: the artifact had expired or was overwritten by a later attempt. */
  'expired',
]);
export type JunitStatus = z.infer<typeof junitStatusSchema>;

const runBase = {
  run_id: z.number().int().positive(),
  attempt: z.number().int().positive(),
  sha: z.string(),
  /** The branch for a push, the head branch for a pull request. */
  branch: z.string().nullable(),
  pr: z.number().int().positive().nullable(),
  /** none: GitHub was asked which pull request the commit belongs to, and none matched (the collector does not ask again). */
  pr_lookup: z.literal('none').optional(),
  event: z.string(),
  /** When the run was created (the first attempt). */
  created_at: isoTime,
  /** When this attempt started. */
  attempt_started_at: isoTime.nullable(),
  recorded_at: isoTime,
  /** live: written by the run's own record step; backfill: rebuilt later from the API. */
  source: z.enum(['live', 'backfill']),
  /** The recorder's own problems (never a reason to fail the run). */
  problems: z.array(z.string()),
};

export const ciRecordSchema = z.object({
  schema: z.literal(CI_SCHEMA),
  kind: z.literal('ci'),
  ...runBase,
  /** workflow_dispatch input ios_mutation: a run that is expected to fail (ADR 0012). */
  mutation: z.string().nullable(),
  jobs: z.array(jobSchema),
  tests: z.array(testSchema),
  junit: z.record(z.enum(PLATFORMS), junitStatusSchema),
});
export type CiRecord = z.infer<typeof ciRecordSchema>;

export const experimentSchema = z.object({
  id: z.string(),
  verdict: z.enum(['pass', 'fail', 'flaky']),
  passed: z.number().int().nonnegative(),
  iterations: z.number().int().nonnegative(),
  /** Scalar key numbers of the last iteration, flattened (a.b=1), at most 20. */
  numbers: z.record(z.string(), z.number()),
  failures: z.array(z.string()),
});
export type ExperimentRecord = z.infer<typeof experimentSchema>;

export const chaosRecordSchema = z.object({
  schema: z.literal(CHAOS_SCHEMA),
  kind: z.literal('chaos'),
  ...runBase,
  job_conclusion: z.string().nullable(),
  experiments: z.array(experimentSchema),
  /** CH-003's attempt_ms.p95, the worst iteration: the one tracked chaos number. */
  ch003_p95_ms: z.number().nullable(),
});
export type ChaosRecord = z.infer<typeof chaosRecordSchema>;

export type AnyRecord = CiRecord | ChaosRecord;

export function parseRecord(value: unknown): AnyRecord {
  const kind = (value as { kind?: unknown } | null)?.kind;
  return kind === 'chaos' ? chaosRecordSchema.parse(value) : ciRecordSchema.parse(value);
}
