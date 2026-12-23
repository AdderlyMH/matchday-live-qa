import { parseJUnit } from './junit';
import { cleanMessage } from './redact';
import type { CiRecord, JobRecord, JunitStatus, Platform, TestRecord } from './types';
import { CI_SCHEMA, PLATFORMS } from './types';

/** The parts of a GitHub workflow job (REST: actions/runs/{id}/attempts/{n}/jobs) a record keeps. */
export interface ApiStep {
  name: string;
  status: string;
  conclusion: string | null;
  number?: number;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface ApiJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  /** The attempt the job ran in; GitHub sets it on every job. */
  run_attempt?: number;
  steps?: ApiStep[];
}

export interface RunMeta {
  run_id: number;
  attempt: number;
  sha: string;
  branch: string | null;
  pr: number | null;
  event: string;
  created_at: string;
  attempt_started_at: string | null;
  mutation: string | null;
}

export interface JunitFile {
  name: string;
  xml: string;
}

export interface RecordInput {
  meta: RunMeta;
  jobs: ApiJob[];
  /** Failure annotations and log excerpts per job id, raw (they are redacted here). */
  messages: Map<number, string[]>;
  /** A platform's JUnit files; absent or null: the artifact was not there. */
  junit: Partial<Record<Platform, JunitFile[] | null>>;
  source: 'live' | 'backfill';
  now: Date;
  /** Problems met while gathering the input (an API call that failed, ...). */
  problems: string[];
  /** Name prefix of the job that writes the record: it is still running, so it is left out. */
  selfJob?: string;
}

/** The job that runs each platform's scenario tests and uploads junit-<platform> (ci.yml). */
export const PLATFORM_JOBS: Record<Platform, RegExp> = {
  'tv-web': /^tv-web end to end\b/,
  android: /^Android instrumented tests\b/,
  ios: /^iOS UI tests\b/,
};

export function platformOfJob(name: string): Platform | null {
  return PLATFORMS.find((platform) => PLATFORM_JOBS[platform].test(name)) ?? null;
}

function secondsBetween(
  start: string | null | undefined,
  end: string | null | undefined,
): number | null {
  if (!start || !end) return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 1000) : null;
}

const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const GENERIC = /^(##\[error\])?Process completed with exit code \d+\.?$/;

function jobRecord(job: ApiJob, attempt: number, raw: string[]): JobRecord {
  const steps = job.steps ?? [];
  const messages: string[] = [];
  for (const text of raw) {
    const clean = cleanMessage(text, 300);
    if (clean !== null && !messages.includes(clean)) messages.push(clean);
  }
  // The runner's generic last line says nothing when a better line is there.
  const specific = messages.filter((m) => !GENERIC.test(m));
  return {
    name: job.name,
    conclusion: job.conclusion,
    ran_in_attempt: job.run_attempt ?? attempt,
    started_at: job.started_at,
    completed_at: job.completed_at,
    duration_s: secondsBetween(job.started_at, job.completed_at),
    failed_step: steps.find((s) => s.conclusion !== null && FAILED.has(s.conclusion))?.name ?? null,
    steps: steps.map((s) => ({
      name: s.name,
      conclusion: s.conclusion,
      duration_s: secondsBetween(s.started_at, s.completed_at),
    })),
    messages: (specific.length > 0 ? specific : messages).slice(0, 12),
  };
}

/**
 * A job that ended without a single step: skipped, or it never got a runner.
 * It uploaded nothing, so a JUnit artifact found now (fixed name) is an earlier attempt's.
 */
const neverStarted = (job: JobRecord): boolean =>
  job.steps.length === 0 && job.conclusion !== null && job.conclusion !== 'success';

/**
 * One record for one run attempt: its jobs, and the scenario tests of every
 * platform whose test job ran in THIS attempt. A job that "re-run failed
 * jobs" carried over from an earlier attempt keeps its conclusion here, but
 * its JUnit (fixed artifact name, overwritten) belongs to that attempt's record.
 * The same holds for a job that never started in this attempt.
 */
export function buildCiRecord(input: RecordInput): CiRecord {
  const { meta } = input;
  const problems = [...input.problems];
  const jobs = input.jobs
    .filter((job) => !(input.selfJob && job.name.startsWith(input.selfJob)))
    .map((job) => jobRecord(job, meta.attempt, input.messages.get(job.id) ?? []));

  const tests: TestRecord[] = [];
  const junit = {} as Record<Platform, JunitStatus>;
  for (const platform of PLATFORMS) {
    const job = jobs.find((j) => PLATFORM_JOBS[platform].test(j.name));
    if (job && (job.ran_in_attempt < meta.attempt || (meta.attempt > 1 && neverStarted(job)))) {
      junit[platform] = 'carried';
      continue;
    }
    const files = input.junit[platform];
    if (!files || files.length === 0) {
      junit[platform] = input.source === 'backfill' ? 'expired' : 'missing';
      continue;
    }
    junit[platform] = 'read';
    for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
      try {
        tests.push(
          ...parseJUnit(
            file.xml,
            platform,
            tests.filter((t) => t.platform === platform).length + 1,
          ),
        );
      } catch (error) {
        junit[platform] = 'unreadable';
        problems.push(`${platform} ${file.name}: ${(error as Error).message}`);
      }
    }
  }

  return {
    schema: CI_SCHEMA,
    kind: 'ci',
    ...meta,
    recorded_at: input.now.toISOString(),
    source: input.source,
    problems,
    jobs,
    tests,
    junit,
  };
}

/** An absolute file path (not a URL: nothing before the first slash), captured to its file name. */
export const ABSOLUTE_PATH = /(?<![\w:/.])(?:\/[\w.@-]+){2,}\/([\w.@-]+)/g;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/;
const WHY =
  /##\[error\]|\bFAILURE\b|\bFAILED\b|\b[Ee]rror:|\b429\b|Too Many Requests|timed out|not within|not acquired|Could not resolve|Exception\b|exit code/;

/**
 * The lines of a job log that say why it failed: those that match a
 * failure pattern, without the runner's timestamps, the last `max` of them.
 * Only these lines (redacted) are kept, never the log.
 */
export function logExcerpt(log: string, max = 8): string[] {
  const lines = log
    .split(/\r?\n/)
    // The runner's checkout path says nothing about the failure and costs a third of the line.
    .map((line) => line.replace(TIMESTAMP, '').replace(ABSOLUTE_PATH, '$1').trim())
    .filter((line) => WHY.test(line));
  return lines.slice(-max);
}
