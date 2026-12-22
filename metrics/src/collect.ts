/**
 * Gathering records: the live record a CI or chaos run writes about itself,
 * and the collector's pass over recent runs (their record artifacts, or a
 * record rebuilt from the API when there is none: backfill).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildChaosRecord } from './chaos-record';
import type { ApiArtifact, ApiPull, ApiRun } from './github';
import { GitHubError } from './github';
import { hasRecord, loadHistory, writeRecord } from './history';
import type { ApiJob, JunitFile, RunMeta } from './record';
import { buildCiRecord, logExcerpt, PLATFORM_JOBS } from './record';
import type { ChaosRecord, CiRecord, Platform } from './types';
import { parseRecord, PLATFORMS } from './types';
import { readZip } from './zip';

/** The Actions calls the collector makes (actions: read, checks: read). GitHubClient implements it. */
export interface ActionsApi {
  requests: number;
  rateRemaining: number | null;
  getRun(id: number): Promise<ApiRun>;
  getRunAttempt(id: number, attempt: number): Promise<ApiRun>;
  listWorkflowRuns(workflow: string, since: string): Promise<ApiRun[]>;
  listJobs(runId: number, attempt: number): Promise<ApiJob[]>;
  listArtifacts(runId: number): Promise<ApiArtifact[]>;
  downloadArtifact(id: number): Promise<Uint8Array>;
  jobLog(jobId: number): Promise<string>;
  annotations(checkRunId: number): Promise<string[]>;
  /** The pull requests a commit is part of (pull-requests: read). */
  pullRequestsForCommit(sha: string): Promise<ApiPull[]>;
}

export const WORKFLOWS = { ci: 'ci.yml', chaos: 'chaos.yml' } as const;
export const RECORD_JOB = 'Record metrics';
/** Failed jobs whose log is read for a record (a log can be megabytes; only matching lines are kept). */
const MAX_LOGS = 4;

export function recordArtifactName(kind: 'ci' | 'chaos', runId: number, attempt: number): string {
  return `metrics-record-${kind}-${runId}-${attempt}`;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function metaOf(
  run: ApiRun,
  attempt: number,
  prFromEvent: number | null,
): Omit<RunMeta, 'mutation'> {
  return {
    run_id: run.id,
    attempt,
    sha: run.head_sha,
    branch: run.head_branch,
    pr: run.pull_requests?.[0]?.number ?? prFromEvent,
    event: run.event,
    created_at: run.created_at,
    attempt_started_at: run.run_started_at ?? null,
  };
}

/** Annotations and log lines of the failed jobs. */
async function failureMessages(
  api: ActionsApi,
  jobs: ApiJob[],
  problems: string[],
): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  const failed = jobs.filter(
    (j) =>
      j.conclusion === 'failure' ||
      j.conclusion === 'timed_out' ||
      j.conclusion === 'startup_failure',
  );
  for (const [i, job] of failed.entries()) {
    const lines: string[] = [];
    try {
      lines.push(...(await api.annotations(job.id)));
    } catch (error) {
      problems.push(`annotations of ${job.name}: ${message(error)}`);
    }
    if (i < MAX_LOGS && (job.steps?.length ?? 0) > 0) {
      try {
        lines.push(...logExcerpt(await api.jobLog(job.id)));
      } catch (error) {
        problems.push(`log of ${job.name}: ${message(error)}`);
      }
    }
    out.set(job.id, lines);
  }
  return out;
}

function readJunitDir(dir: string): JunitFile[] | null {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) =>
    f.endsWith('.xml'),
  );
  return files.map((name) => ({
    name: name.replace(/\\/g, '/'),
    xml: readFileSync(join(dir, name), 'utf8'),
  }));
}

export interface LiveCiOptions {
  api: ActionsApi;
  runId: number;
  attempt: number;
  /** reports/junit: one folder per platform, as the record job downloads them. */
  junitRoot: string;
  /** workflow_dispatch input ios_mutation ('' when none). */
  mutation: string;
  /** github.event.pull_request.number, for a fork PR where the API lists none. */
  prFromEvent: number | null;
  now: Date;
}

/** The record a CI run writes about its own attempt. Never throws: what fails is a problem in the record. */
export async function liveCiRecord(options: LiveCiOptions): Promise<CiRecord> {
  const { api, runId, attempt, now } = options;
  const problems: string[] = [];
  let meta: Omit<RunMeta, 'mutation'> = {
    run_id: runId,
    attempt,
    sha: 'unknown',
    branch: null,
    pr: options.prFromEvent,
    event: 'unknown',
    created_at: now.toISOString(),
    attempt_started_at: null,
  };
  try {
    meta = metaOf(await api.getRunAttempt(runId, attempt), attempt, options.prFromEvent);
  } catch (error) {
    problems.push(`run meta: ${message(error)}`);
  }
  let jobs: ApiJob[] = [];
  try {
    jobs = await api.listJobs(runId, attempt);
  } catch (error) {
    problems.push(`jobs: ${message(error)}`);
  }
  const messages = await failureMessages(api, jobs, problems);
  const junit: Partial<Record<Platform, JunitFile[] | null>> = {};
  for (const p of PLATFORMS) junit[p] = readJunitDir(join(options.junitRoot, p));
  return buildCiRecord({
    meta: { ...meta, mutation: options.mutation.trim() === '' ? null : options.mutation.trim() },
    jobs,
    messages,
    junit,
    source: 'live',
    now,
    problems,
    selfJob: RECORD_JOB,
  });
}

export interface LiveChaosOptions {
  api: ActionsApi;
  runId: number;
  attempt: number;
  summaryFile: string;
  /** job.status at the time of the record step: success, failure or cancelled. */
  jobStatus: string;
  now: Date;
}

export async function liveChaosRecord(options: LiveChaosOptions): Promise<ChaosRecord> {
  const problems: string[] = [];
  let meta: Omit<RunMeta, 'mutation'> = {
    run_id: options.runId,
    attempt: options.attempt,
    sha: 'unknown',
    branch: null,
    pr: null,
    event: 'unknown',
    created_at: options.now.toISOString(),
    attempt_started_at: null,
  };
  try {
    meta = metaOf(
      await options.api.getRunAttempt(options.runId, options.attempt),
      options.attempt,
      null,
    );
  } catch (error) {
    problems.push(`run meta: ${message(error)}`);
  }
  let summary: unknown;
  if (existsSync(options.summaryFile)) {
    try {
      summary = JSON.parse(readFileSync(options.summaryFile, 'utf8'));
    } catch (error) {
      problems.push(`summary: ${message(error)}`);
    }
  }
  return buildChaosRecord({
    meta,
    summary,
    jobConclusion: options.jobStatus || null,
    source: 'live',
    now: options.now,
    problems,
  });
}

// ---------- the collector ----------

export interface CollectOptions {
  /** Runs created in the last `days` days. 3 for a regular update, 90 for a backfill. */
  days: number;
  now: Date;
}

export interface CollectReport {
  /** Record artifacts read. */
  live: number;
  /** Attempts rebuilt from the API (no record artifact). */
  backfilled: number;
  /** Attempts already in the history. */
  skipped: number;
  /** Pull-request records (new or already stored) whose pr was found from their commit. */
  prs_resolved: number;
  /** The request budget ran out: run again to continue (newest runs come first). */
  partial: boolean;
  problems: string[];
  requests: number;
}

const emptyReport = (): CollectReport => ({
  live: 0,
  backfilled: 0,
  skipped: 0,
  prs_resolved: 0,
  partial: false,
  problems: [],
  requests: 0,
});

class BudgetExhausted extends Error {}

async function call<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof GitHubError && /budget/.test(error.message))
      throw new BudgetExhausted(error.message);
    throw error;
  }
}

async function artifactFiles(
  api: ActionsApi,
  artifact: ApiArtifact,
): Promise<{ name: string; data: Buffer }[]> {
  return readZip(await call(api.downloadArtifact(artifact.id)));
}

/** Rebuilds one CI attempt from the API; JUnit only for the platforms whose artifact this attempt produced. */
async function backfillCi(
  api: ActionsApi,
  run: ApiRun,
  attempt: number,
  junit: Partial<Record<Platform, JunitFile[]>>,
  producedIn: Partial<Record<Platform, number>>,
  now: Date,
): Promise<CiRecord> {
  const problems: string[] = [];
  const meta = metaOf(await call(api.getRunAttempt(run.id, attempt)), attempt, null);
  const jobs = await call(api.listJobs(run.id, attempt));
  const messages = await failureMessages(api, jobs, problems);
  const mine: Partial<Record<Platform, JunitFile[] | null>> = {};
  for (const p of PLATFORMS) mine[p] = producedIn[p] === attempt ? (junit[p] ?? null) : null;
  return buildCiRecord({
    meta: { ...meta, mutation: null },
    jobs,
    messages,
    junit: mine,
    source: 'backfill',
    now,
    problems,
    selfJob: RECORD_JOB,
  });
}

async function backfillChaos(
  api: ActionsApi,
  run: ApiRun,
  attempt: number,
  artifacts: ApiArtifact[],
  now: Date,
): Promise<ChaosRecord> {
  const problems: string[] = [];
  const meta = metaOf(await call(api.getRunAttempt(run.id, attempt)), attempt, null);
  const jobs = await call(api.listJobs(run.id, attempt));
  let summary: unknown;
  const reports = artifacts.find(
    (a) => a.name === `chaos-reports-${run.id}-${attempt}` && !a.expired,
  );
  if (reports) {
    const file = (await artifactFiles(api, reports)).find((f) => f.name === 'summary.json');
    if (file) summary = JSON.parse(file.data.toString('utf8'));
  } else problems.push('chaos-reports artifact expired (14 days) or never uploaded');
  return buildChaosRecord({
    meta,
    summary,
    jobConclusion: jobs[0]?.conclusion ?? run.conclusion,
    source: 'backfill',
    now,
    problems,
  });
}

async function collectRun(
  api: ActionsApi,
  dir: string,
  kind: 'ci' | 'chaos',
  run: ApiRun,
  now: Date,
  report: CollectReport,
  only: number | null = null,
): Promise<void> {
  const todo: number[] = [];
  for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
    if (only !== null && attempt !== only) continue;
    const existing = hasRecord(dir, kind, run.id, attempt);
    if (existing.source === 'live') report.skipped += 1;
    else todo.push(attempt);
  }
  if (todo.length === 0) return;
  const artifacts = await call(api.listArtifacts(run.id));
  const needsBackfill: number[] = [];
  for (const attempt of todo) {
    const name = recordArtifactName(kind, run.id, attempt);
    const artifact = artifacts.find((a) => a.name === name && !a.expired);
    if (artifact) {
      try {
        const json = (await artifactFiles(api, artifact)).find((f) => f.name.endsWith('.json'));
        if (!json) throw new Error('no JSON file in the artifact');
        const record = parseRecord(JSON.parse(json.data.toString('utf8')));
        // An artifact is data from the run that made it (a fork's pull request too): it may only speak for itself.
        if (record.kind !== kind || record.run_id !== run.id || record.attempt !== attempt) {
          throw new Error(
            `the record is for run ${record.run_id} attempt ${record.attempt}, not run ${run.id} attempt ${attempt}`,
          );
        }
        writeRecord(dir, record);
        report.live += 1;
        continue;
      } catch (error) {
        if (error instanceof BudgetExhausted) throw error;
        report.problems.push(`${name}: ${message(error).split('\n')[0]}`);
      }
    }
    if (hasRecord(dir, kind, run.id, attempt).exists) report.skipped += 1;
    else needsBackfill.push(attempt);
  }
  if (needsBackfill.length === 0) return;
  if (kind === 'chaos') {
    for (const attempt of needsBackfill) {
      writeRecord(dir, await backfillChaos(api, run, attempt, artifacts, now));
      report.backfilled += 1;
    }
    return;
  }
  // The JUnit artifacts have fixed names and are overwritten by "re-run failed jobs":
  // what is left belongs to the attempt in which each platform's job last ran.
  const latestJobs = await call(api.listJobs(run.id, run.run_attempt));
  const producedIn: Partial<Record<Platform, number>> = {};
  const junit: Partial<Record<Platform, JunitFile[]>> = {};
  for (const p of PLATFORMS) {
    const job = latestJobs.find((j) => PLATFORM_JOBS[p].test(j.name));
    const artifact = artifacts.find((a) => a.name === `junit-${p}` && !a.expired);
    if (!job || !artifact || !needsBackfill.includes(job.run_attempt ?? run.run_attempt)) continue;
    producedIn[p] = job.run_attempt ?? run.run_attempt;
    try {
      junit[p] = (await artifactFiles(api, artifact))
        .filter((f) => f.name.endsWith('.xml'))
        .map((f) => ({ name: f.name, xml: f.data.toString('utf8') }));
    } catch (error) {
      if (error instanceof BudgetExhausted) throw error;
      report.problems.push(`run ${run.id} junit-${p}: ${message(error)}`);
    }
  }
  for (const attempt of needsBackfill) {
    writeRecord(dir, await backfillCi(api, run, attempt, junit, producedIn, now));
    report.backfilled += 1;
  }
}

/**
 * The record of ONE CI run attempt (null: the latest), outside any history:
 * its record artifact, else rebuilt from the API, exactly as collect does.
 */
export async function fetchCiRecord(
  api: ActionsApi,
  runId: number,
  attempt: number | null,
  now: Date,
): Promise<CiRecord> {
  const run = await api.getRun(runId);
  const wanted = attempt ?? run.run_attempt;
  if (wanted > run.run_attempt)
    throw new Error(`run ${runId} has ${run.run_attempt} attempt(s), not ${wanted}`);
  if (run.status !== 'completed' && wanted === run.run_attempt)
    throw new Error(`run ${runId} attempt ${wanted} is not completed (${run.status})`);
  const dir = mkdtempSync(join(tmpdir(), 'matchday-run-'));
  try {
    const report = emptyReport();
    await collectRun(api, dir, 'ci', run, now, report, wanted);
    const record = loadHistory(dir).ci[0];
    if (!record) throw new Error(`run ${runId}: no record (${report.problems.join('; ')})`);
    return { ...record, problems: [...record.problems, ...report.problems] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Events whose run belongs to a pull request. */
const PR_EVENTS = new Set(['pull_request', 'pull_request_target']);

function ciRecordFiles(dir: string): string[] {
  const base = join(dir, 'records', 'ci');
  if (!existsSync(base)) return [];
  return readdirSync(base, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(base, f));
}

/**
 * The pull requests a run's commit belongs to, best evidence first: those
 * whose head IS the commit (on the run's branch, else on any), else those
 * from the run's head branch. The last is a run of an earlier push: the
 * pull request's head has moved on since. A pull request that only contains
 * the commit (it merged that branch) is never a match.
 */
function matchingPulls(pulls: readonly ApiPull[], sha: string, branch: string | null): number[] {
  const heads = pulls.filter((p) => p.head.sha === sha);
  const sameBranch = (list: readonly ApiPull[]): readonly ApiPull[] =>
    branch === null ? [] : list.filter((p) => p.head.ref === branch);
  const best = [sameBranch(heads), heads, sameBranch(pulls)].find((list) => list.length > 0) ?? [];
  return [...new Set(best.map((p) => p.number))];
}

/**
 * The pr of every pull-request record that has none, new or stored long
 * ago. A backfill reads the run from the API, and GitHub lists no pull
 * request on a run once its pull request is merged or closed (and never for
 * a fork's): the record then has pr null, and a `pr:` label never matches
 * it. See matchingPulls for which pull request it is. One request per
 * commit. When GitHub answers and none matches (a force-pushed branch), the
 * record says so (pr_lookup: none) and is not asked about again. Only `pr`
 * or `pr_lookup` of the stored record changes.
 */
async function resolvePullRequests(
  api: ActionsApi,
  dir: string,
  report: CollectReport,
): Promise<void> {
  const answers = new Map<string, ApiPull[]>();
  const reported = new Set<string>();
  for (const file of ciRecordFiles(dir)) {
    let raw: {
      pr?: unknown;
      pr_lookup?: unknown;
      event?: unknown;
      sha?: unknown;
      branch?: unknown;
      run_id?: unknown;
    };
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as typeof raw;
    } catch {
      continue; // loadHistory reports unreadable files
    }
    if (raw.pr !== null || typeof raw.event !== 'string' || !PR_EVENTS.has(raw.event)) continue;
    if (raw.pr_lookup === 'none') continue;
    const sha = typeof raw.sha === 'string' ? raw.sha : 'unknown';
    if (sha === 'unknown') continue;
    const branch = typeof raw.branch === 'string' ? raw.branch : null;
    let pulls = answers.get(sha);
    if (!pulls) {
      pulls = await call(api.pullRequestsForCommit(sha));
      answers.set(sha, pulls);
    }
    const numbers = matchingPulls(pulls, sha, branch);
    const where = `${sha} (${branch ?? 'no branch'})`;
    if (numbers.length !== 1 && !reported.has(where)) {
      reported.add(where);
      report.problems.push(
        numbers.length === 0
          ? `run ${String(raw.run_id)}: no pull request matches ${where}; not asked again`
          : `run ${String(raw.run_id)}: pull requests ${numbers.join(', ')} all match ${where}; pr left empty`,
      );
    }
    if (numbers.length > 1) continue;
    const change = numbers.length === 1 ? { pr: numbers[0]! } : { pr_lookup: 'none' as const };
    writeFileSync(file, `${JSON.stringify({ ...raw, ...change })}\n`);
    if (numbers.length === 1) report.prs_resolved += 1;
  }
}

/**
 * Every completed CI and chaos run of the last `days` days, newest first:
 * each attempt's record artifact if it has one, else a record rebuilt from
 * the API. Stops cleanly when the request budget runs out (a later run
 * continues: recorded attempts are skipped).
 */
export async function collect(
  api: ActionsApi,
  dir: string,
  options: CollectOptions,
): Promise<CollectReport> {
  const report = emptyReport();
  const since = new Date(options.now.getTime() - options.days * 86_400_000)
    .toISOString()
    .slice(0, 10);
  try {
    const runs: { kind: 'ci' | 'chaos'; run: ApiRun }[] = [];
    for (const kind of ['ci', 'chaos'] as const) {
      for (const run of await call(api.listWorkflowRuns(WORKFLOWS[kind], since)))
        runs.push({ kind, run });
    }
    runs.sort((a, b) => b.run.created_at.localeCompare(a.run.created_at) || b.run.id - a.run.id);
    for (const { kind, run } of runs) {
      try {
        await collectRun(api, dir, kind, run, options.now, report);
      } catch (error) {
        if (error instanceof BudgetExhausted) throw error;
        report.problems.push(`${kind} run ${run.id}: ${message(error)}`);
      }
    }
    await resolvePullRequests(api, dir, report);
  } catch (error) {
    if (!(error instanceof BudgetExhausted)) throw error;
    report.partial = true;
    report.problems.unshift(`stopped early: ${error.message}; run the collector again to continue`);
  }
  report.requests = api.requests;
  return report;
}
