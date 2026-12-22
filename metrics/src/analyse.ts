/**
 * The metrics of docs/metrics.md, computed from run records. Every function
 * here is pure: records (and rule files) in, numbers out.
 */
import type { HumanLabel, QuarantineEntry, Rule } from './config';
import type { FailureFacts, Suspected } from './classify';
import { classify, humanLabel, testsInLines } from './classify';
import { ABSOLUTE_PATH, PLATFORM_JOBS } from './record';
import type { Spread } from './stats';
import { DAY_MS, daysBetween, ratio, spread } from './stats';
import type { ChaosRecord, CiRecord, JobRecord, Label, Platform } from './types';
import { PLATFORMS } from './types';

const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

export function jobResult(conclusion: string | null): 'passed' | 'failed' | null {
  if (conclusion === 'success') return 'passed';
  return conclusion !== null && FAILED.has(conclusion) ? 'failed' : null;
}

/** A push to main (not a pull request whose head branch is called main). */
export const isMain = (r: Pick<CiRecord, 'event' | 'branch'>): boolean =>
  r.event === 'push' && r.branch === 'main';

/** Mutation runs (workflow_dispatch, ADR 0012) are expected to fail: they never count as results. */
export const isMeasured = (r: CiRecord): boolean =>
  r.mutation === null && r.event !== 'workflow_dispatch';

const ranHere = (j: JobRecord, r: CiRecord): boolean => j.ran_in_attempt === r.attempt;

function jobOfPlatform(r: CiRecord, platform: Platform): JobRecord | undefined {
  return r.jobs.find((j) => PLATFORM_JOBS[platform].test(j.name));
}

const chronological = <T extends { created_at: string; run_id: number }>(a: T, b: T): number =>
  a.created_at.localeCompare(b.created_at) || a.run_id - b.run_id;

// ---------- observations ----------

/** One result of one test or job in one attempt. */
export interface Observation {
  /** "<platform>|<test name>" or "job|<job name>". */
  key: string;
  kind: 'test' | 'job';
  name: string;
  platform: Platform | null;
  scenario: string | null;
  run_id: number;
  attempt: number;
  sha: string;
  branch: string | null;
  pr: number | null;
  event: string;
  created_at: string;
  result: 'passed' | 'failed';
  message: string;
  index: number | null;
  job: string;
  step: string | null;
}

/**
 * Every measured result: tests that passed or failed (skipped ones are not
 * results), and jobs that succeeded or failed IN this attempt (a job carried
 * over by "re-run failed jobs" belongs to its own attempt; cancelled and
 * skipped jobs are not results, nor is a knock-on failure: see knockOn).
 */
export function observe(records: readonly CiRecord[]): Observation[] {
  const out: Observation[] = [];
  for (const r of records.filter(isMeasured)) {
    const base = {
      run_id: r.run_id,
      attempt: r.attempt,
      sha: r.sha,
      branch: r.branch,
      pr: r.pr,
      event: r.event,
      created_at: r.created_at,
    };
    for (const j of r.jobs) {
      const result = jobResult(j.conclusion);
      if (result === null || !ranHere(j, r)) continue;
      // A knock-on (plan-check or parity on the missing artifact of a job that did not
      // succeed) is not a result of its own: it never makes that job flaky.
      if (result === 'failed' && knockOn(r, j) !== null) continue;
      out.push({
        ...base,
        key: `job|${j.name}`,
        kind: 'job',
        name: j.name,
        platform: null,
        scenario: null,
        result,
        message: j.messages.join(' | '),
        index: null,
        job: j.name,
        step: j.failed_step,
      });
    }
    for (const t of r.tests) {
      if (t.result === 'skipped') continue;
      const j = jobOfPlatform(r, t.platform);
      out.push({
        ...base,
        key: `${t.platform}|${t.name}`,
        kind: 'test',
        name: t.name,
        platform: t.platform,
        scenario: t.scenario,
        result: t.result,
        message: t.message ?? '',
        index: t.index,
        job: j?.name ?? '',
        step: j?.failed_step ?? null,
      });
    }
  }
  return out;
}

// ---------- flaky ----------

export interface RunOutcome {
  key: string;
  kind: 'test' | 'job';
  name: string;
  platform: Platform | null;
  scenario: string | null;
  run_id: number;
  sha: string;
  branch: string | null;
  pr: number | null;
  event: string;
  created_at: string;
  attempts: { attempt: number; result: 'passed' | 'failed'; message: string }[];
  /**
   * pass: passed in every attempt it ran in. flaky: failed in one attempt and
   * passed in another of the same run (flaky_by attempts), or failed in every
   * attempt of this run while it passed in another run on the same sha
   * (flaky_by sha). fail: failed, and never passed on this sha.
   */
  outcome: 'pass' | 'fail' | 'flaky';
  flaky_by: 'attempts' | 'sha' | null;
}

export function runOutcomes(observations: readonly Observation[]): RunOutcome[] {
  const groups = new Map<string, Observation[]>();
  for (const o of observations) {
    const id = `${o.key}\u0000${o.run_id}`;
    groups.set(id, [...(groups.get(id) ?? []), o]);
  }
  const outcomes: RunOutcome[] = [...groups.values()].map((obs) => {
    const sorted = [...obs].sort((a, b) => a.attempt - b.attempt);
    const first = sorted[0]!;
    const failed = sorted.some((o) => o.result === 'failed');
    const passed = sorted.some((o) => o.result === 'passed');
    return {
      key: first.key,
      kind: first.kind,
      name: first.name,
      platform: first.platform,
      scenario: first.scenario,
      run_id: first.run_id,
      sha: first.sha,
      branch: first.branch,
      pr: first.pr,
      event: first.event,
      created_at: first.created_at,
      attempts: sorted.map((o) => ({ attempt: o.attempt, result: o.result, message: o.message })),
      outcome: failed && passed ? 'flaky' : failed ? 'fail' : 'pass',
      flaky_by: failed && passed ? 'attempts' : null,
    };
  });
  const passedOnSha = new Set(
    outcomes.filter((o) => o.outcome !== 'fail').map((o) => `${o.key}\u0000${o.sha}`),
  );
  for (const o of outcomes) {
    if (o.outcome === 'fail' && passedOnSha.has(`${o.key}\u0000${o.sha}`)) {
      o.outcome = 'flaky';
      o.flaky_by = 'sha';
    }
  }
  return outcomes.sort((a, b) => chronological(a, b) || a.key.localeCompare(b.key));
}

/** A failure message without what changes from run to run, for grouping. */
export function normaliseMessage(message: string): string {
  return (
    message
      // An absolute path says where the runner checked out, not what failed: keep the file name.
      .replace(ABSOLUTE_PATH, '$1')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
      .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
      .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, '<hex>')
      .replace(/\d+(?:\.\d+)?/g, 'N')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240)
  );
}

export interface MessageGroup {
  signature: string;
  count: number;
  /** The newest message of the group. */
  example: string;
}

export interface FlakeStat {
  key: string;
  kind: 'test' | 'job';
  name: string;
  platform: Platform | null;
  scenario: string | null;
  /** Runs it ran in, within the window. */
  runs: number;
  flaky: number;
  /** Runs where it failed and never passed on that sha. */
  failed: number;
  /** flaky / runs */
  rate: number;
  groups: MessageGroup[];
  last_flaky_at: string | null;
}

/** Flake rate per test and per job over the last `window` runs each ran in (any branch). */
export function flakeStats(outcomes: readonly RunOutcome[], window: number): FlakeStat[] {
  const byKey = new Map<string, RunOutcome[]>();
  for (const o of outcomes) byKey.set(o.key, [...(byKey.get(o.key) ?? []), o]);
  const stats: FlakeStat[] = [];
  for (const [key, all] of byKey) {
    const recent = [...all].sort((a, b) => chronological(b, a)).slice(0, window);
    const flaky = recent.filter((o) => o.outcome === 'flaky');
    const groups = new Map<string, MessageGroup>();
    for (const o of flaky) {
      for (const a of o.attempts) {
        if (a.result !== 'failed' || a.message === '') continue;
        const signature = normaliseMessage(a.message);
        const group = groups.get(signature);
        if (group) group.count += 1;
        else groups.set(signature, { signature, count: 1, example: a.message });
      }
    }
    const first = recent[0]!;
    stats.push({
      key,
      kind: first.kind,
      name: first.name,
      platform: first.platform,
      scenario: first.scenario,
      runs: recent.length,
      flaky: flaky.length,
      failed: recent.filter((o) => o.outcome === 'fail').length,
      rate: flaky.length / recent.length,
      groups: [...groups.values()].sort((a, b) => b.count - a.count),
      last_flaky_at: flaky[0]?.created_at ?? null,
    });
  }
  return stats.sort(
    (a, b) =>
      b.flaky - a.flaky ||
      b.rate - a.rate ||
      (a.kind === b.kind ? 0 : a.kind === 'test' ? -1 : 1) ||
      a.key.localeCompare(b.key),
  );
}

// ---------- pass rates ----------

export interface PassRate {
  scenario: string;
  platform: Platform;
  runs: number;
  passed: number;
  rate: number;
  /** Oldest first: true = the scenario passed in that run. */
  history: boolean[];
}

/**
 * Per scenario and platform, main only: in each run, the first attempt in
 * which the platform's tests ran; the scenario passed there if all its tests
 * passed. Over the last `window` such runs.
 */
export function passRates(observations: readonly Observation[], window: number): PassRate[] {
  const perRun = new Map<
    string,
    {
      scenario: string;
      platform: Platform;
      created_at: string;
      run_id: number;
      attempt: number;
      ok: boolean;
    }
  >();
  for (const o of observations) {
    if (o.kind !== 'test' || o.scenario === null || o.platform === null || !isMain(o)) continue;
    const id = `${o.scenario}|${o.platform}|${o.run_id}`;
    const seen = perRun.get(id);
    if (seen && seen.attempt < o.attempt) continue;
    if (!seen || seen.attempt > o.attempt) {
      perRun.set(id, {
        scenario: o.scenario,
        platform: o.platform,
        created_at: o.created_at,
        run_id: o.run_id,
        attempt: o.attempt,
        ok: o.result === 'passed',
      });
    } else seen.ok &&= o.result === 'passed';
  }
  const byCell = new Map<string, (typeof perRun extends Map<string, infer V> ? V : never)[]>();
  for (const v of perRun.values()) {
    const id = `${v.scenario}|${v.platform}`;
    byCell.set(id, [...(byCell.get(id) ?? []), v]);
  }
  return [...byCell.values()]
    .map((runs) => {
      const recent = [...runs]
        .sort((a, b) => chronological(b, a))
        .slice(0, window)
        .reverse();
      const passed = recent.filter((r) => r.ok).length;
      return {
        scenario: recent[0]!.scenario,
        platform: recent[0]!.platform,
        runs: recent.length,
        passed,
        rate: passed / recent.length,
        history: recent.map((r) => r.ok),
      };
    })
    .sort(
      (a, b) =>
        a.scenario.localeCompare(b.scenario) ||
        PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform),
    );
}

export interface RunRate {
  runs: number;
  green: number;
  rate: number | null;
  /** Oldest first. */
  history: boolean[];
}

/** Main CI runs, first attempt: green when no job failed. A run with no job that passed or failed (all cancelled) does not count. */
export function mainPassRate(records: readonly CiRecord[], window: number): RunRate {
  const verdicts = records
    .filter((r) => isMeasured(r) && isMain(r) && r.attempt === 1)
    .map((r) => {
      const results = r.jobs.map((j) => jobResult(j.conclusion)).filter((x) => x !== null);
      return { r, verdict: results.length === 0 ? null : !results.includes('failed') };
    })
    .filter((v) => v.verdict !== null)
    .sort((a, b) => chronological(b.r, a.r))
    .slice(0, window)
    .reverse();
  const green = verdicts.filter((v) => v.verdict).length;
  return {
    runs: verdicts.length,
    green,
    rate: ratio(green, verdicts.length),
    history: verdicts.map((v) => v.verdict === true),
  };
}

// ---------- failures and labels ----------

export interface FailureItem extends FailureFacts {
  sha: string;
  branch: string | null;
  event: string;
  scenario: string | null;
  suspected: Suspected | null;
  human: HumanLabel | null;
  /** The human label, else the suspected one, else null (unlabelled). */
  label: Label | null;
  flaky: boolean;
  /**
   * Set when this failure is a knock-on (see knockOn): the jobs whose
   * missing artifact made it fail. Never a failure of its own, never debt.
   */
  knock_on: KnockOn[] | null;
  /** Reliability debt: unlabelled, not a knock-on, and on main or flaky. */
  debt: boolean;
  age_days: number;
}

export interface KnockOn {
  artifact: string;
  /** The job that uploads the artifact. */
  job: string;
  conclusion: string;
}

/** Jobs that fail BECAUSE an earlier job failed (they read its reports). */
const DOWNSTREAM = [
  /^Plan check \(scenario x platform/,
  /^Migration parity \(tv-web, android and ios/,
];

/** The platform whose test job uploads each artifact plan-check and parity download (ci.yml). */
export const ARTIFACT_PLATFORM: Readonly<Record<string, Platform>> = {
  'junit-tv-web': 'tv-web',
  'parity-traces': 'tv-web',
  'junit-android': 'android',
  'parity-android': 'android',
  'junit-ios': 'ios',
  'parity-ios': 'ios',
};
const MISSING_ARTIFACT = /Artifact not found for name: ([\w.-]+)/g;
/** Conclusions of a job that uploaded nothing (or not all): "skipped" never ran. */
const NO_UPLOAD = new Set(['failure', 'timed_out', 'startup_failure', 'cancelled', 'skipped']);

/**
 * plan-check or parity failing on "Artifact not found for name: junit-ios"
 * (or parity-*) is a knock-on when the job that uploads that artifact failed
 * or was cancelled in the same attempt: it says nothing the other job's
 * result does not already say. When that job succeeded, the artifact should
 * be there, and its absence is a failure of its own (null here).
 */
export function knockOn(r: CiRecord, j: JobRecord): KnockOn[] | null {
  if (!DOWNSTREAM.some((d) => d.test(j.name))) return null;
  const names = [
    ...new Set(j.messages.flatMap((m) => [...m.matchAll(MISSING_ARTIFACT)].map((x) => x[1]!))),
  ];
  if (names.length === 0) return null;
  const causes: KnockOn[] = [];
  for (const artifact of names) {
    const platform = ARTIFACT_PLATFORM[artifact];
    const producer = platform === undefined ? undefined : jobOfPlatform(r, platform);
    if (!producer || !NO_UPLOAD.has(producer.conclusion ?? '')) return null;
    causes.push({ artifact, job: producer.name, conclusion: producer.conclusion! });
  }
  return causes;
}

/** One failure of one record, before anybody labels it. */
export interface RecordFailure {
  facts: FailureFacts;
  scenario: string | null;
  /** The observation key: "<platform>|<test name>" or "job|<job name>". */
  key: string;
  knock_on: KnockOn[] | null;
}

/**
 * The failures of one run attempt: each failed test, and each failed job
 * that no failed test of the same attempt explains. plan-check and parity
 * failing on the missing artifact of a job that did not succeed are
 * knock-ons; failing when another job of the attempt failed, they are
 * consequences, not failures. No rule and no label is read here (the triage
 * agent, agents/, starts from the same facts).
 */
export function recordFailures(r: CiRecord): RecordFailure[] {
  const out: RecordFailure[] = [];
  const base = { run_id: r.run_id, attempt: r.attempt, pr: r.pr, created_at: r.created_at };
  const failedTests = r.tests.filter((t) => t.result === 'failed');
  for (const t of failedTests) {
    const j = jobOfPlatform(r, t.platform);
    out.push({
      facts: {
        ...base,
        kind: 'test',
        platform: t.platform,
        job: j?.name ?? '',
        step: j?.failed_step ?? null,
        test: t.name,
        message: t.message ?? '',
        lines: t.message ? [t.message] : [],
        tests_in_message: [],
        index: t.index,
      },
      scenario: t.scenario,
      key: `${t.platform}|${t.name}`,
      knock_on: null,
    });
  }
  const failedJobs = r.jobs.filter((j) => ranHere(j, r) && jobResult(j.conclusion) === 'failed');
  for (const j of failedJobs) {
    const platform = PLATFORMS.find((p) => PLATFORM_JOBS[p].test(j.name)) ?? null;
    if (platform !== null && failedTests.some((t) => t.platform === platform)) continue;
    const knock = knockOn(r, j);
    if (
      knock === null &&
      DOWNSTREAM.some((d) => d.test(j.name)) &&
      failedJobs.some((other) => other !== j && !DOWNSTREAM.some((d) => d.test(other.name)))
    )
      continue;
    out.push({
      facts: {
        ...base,
        kind: 'job',
        platform,
        job: j.name,
        step: j.failed_step,
        test: null,
        message: j.messages.join(' | '),
        lines: j.messages,
        tests_in_message: testsInLines(j.messages),
        index: null,
      },
      scenario: null,
      key: `job|${j.name}`,
      knock_on: knock,
    });
  }
  return out;
}

/** Every failure to label (recordFailures) of the measured records, with its suspected and human labels. */
export function failures(
  records: readonly CiRecord[],
  outcomes: readonly RunOutcome[],
  rules: readonly Rule[],
  labels: readonly HumanLabel[],
  now: Date,
): FailureItem[] {
  const flaky = new Set(
    outcomes.filter((o) => o.outcome === 'flaky').map((o) => `${o.key}\u0000${o.run_id}`),
  );
  return [...records]
    .filter(isMeasured)
    .sort((a, b) => chronological(a, b) || a.attempt - b.attempt)
    .flatMap((r) =>
      recordFailures(r).map(({ facts, scenario, key, knock_on }) => {
        const suspected = classify(facts, rules);
        const human = humanLabel(facts, labels);
        const label = human?.label ?? suspected?.label ?? null;
        const isFlaky = flaky.has(`${key}\u0000${r.run_id}`);
        return {
          ...facts,
          sha: r.sha,
          branch: r.branch,
          event: r.event,
          scenario,
          suspected,
          human,
          label,
          flaky: isFlaky,
          knock_on,
          debt: knock_on === null && label === null && (isMain(r) || isFlaky),
          age_days: daysBetween(r.created_at, now),
        };
      }),
    );
}

// ---------- durations ----------

export interface JobDuration {
  name: string;
  recent: Spread;
  previous: Spread;
  /** p95 recent / p95 previous - 1; null below min samples in either window. */
  growth: number | null;
}

export interface Durations {
  jobs: JobDuration[];
  suites: { platform: Platform; recent: Spread }[];
  /** Wall time of a main attempt: first job start to last job end. */
  ciWall: Spread;
}

/** Job durations per job name: jobs that ran in the attempt and passed or failed. */
export function jobSamples(records: readonly CiRecord[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const r of records.filter(isMeasured)) {
    for (const j of r.jobs) {
      if (!ranHere(j, r) || jobResult(j.conclusion) === null || j.duration_s === null) continue;
      out.set(j.name, [...(out.get(j.name) ?? []), j.duration_s]);
    }
  }
  return out;
}

/** A platform's e2e suite time per record: the sum of its test times, where its JUnit was read. */
export function suiteTotals(records: readonly CiRecord[], platform: Platform): number[] {
  return records
    .filter((r) => isMeasured(r) && r.junit[platform] === 'read')
    .map((r) =>
      r.tests
        .filter((t) => t.platform === platform)
        .reduce((sum, t) => sum + (t.duration_s ?? 0), 0),
    );
}

/** Wall time of each main attempt: first start to last end of the jobs that ran in it. */
export function wallTimes(records: readonly CiRecord[]): number[] {
  return records
    .filter((r) => isMeasured(r) && isMain(r))
    .map((r) => {
      const ran = r.jobs.filter(
        (j) => ranHere(j, r) && jobResult(j.conclusion) !== null && j.started_at && j.completed_at,
      );
      if (ran.length === 0) return null;
      const start = Math.min(...ran.map((j) => Date.parse(j.started_at!)));
      const end = Math.max(...ran.map((j) => Date.parse(j.completed_at!)));
      return Math.round((end - start) / 1000);
    })
    .filter((x): x is number => x !== null);
}

/** Durations over the last 30 days (and the 30 before, for growth). Cancelled and skipped jobs are left out. */
export function durations(records: readonly CiRecord[], now: Date, minSamples: number): Durations {
  const recentFrom = now.getTime() - 30 * DAY_MS;
  const previousFrom = now.getTime() - 60 * DAY_MS;
  const time = (r: CiRecord): number => Date.parse(r.created_at);
  const recentRecords = records.filter((r) => time(r) >= recentFrom && time(r) <= now.getTime());
  const recent = jobSamples(recentRecords);
  const previous = jobSamples(
    records.filter((r) => time(r) >= previousFrom && time(r) < recentFrom),
  );
  const jobs = [...new Set([...recent.keys(), ...previous.keys()])].sort().map((name) => {
    const r = spread(recent.get(name) ?? []);
    const p = spread(previous.get(name) ?? []);
    const growth =
      r.n >= minSamples && p.n >= minSamples && r.p95 !== null && p.p95 ? r.p95 / p.p95 - 1 : null;
    return { name, recent: r, previous: p, growth };
  });
  const suites = PLATFORMS.map((platform) => ({
    platform,
    recent: spread(suiteTotals(recentRecords, platform)),
  })).filter((s) => s.recent.n > 0);
  return { jobs, suites, ciWall: spread(wallTimes(recentRecords)) };
}

// ---------- time to green ----------

export interface TimeToGreen {
  pr: number;
  first_run_at: string;
  green_at: string | null;
  hours: number | null;
  /** Run attempts up to and including the first green one (all of them when none was green). */
  attempts: number;
}

/** Green: at least one job, and every job succeeded or was skipped. */
function isGreen(r: CiRecord): boolean {
  return (
    r.jobs.length > 0 &&
    r.jobs.every((j) => j.conclusion === 'success' || j.conclusion === 'skipped')
  );
}

/** Per pull request: from its first CI run to the end of its first green attempt. */
export function timeToGreen(records: readonly CiRecord[]): TimeToGreen[] {
  const byPr = new Map<number, CiRecord[]>();
  for (const r of records.filter((r) => isMeasured(r) && r.pr !== null))
    byPr.set(r.pr!, [...(byPr.get(r.pr!) ?? []), r]);
  return [...byPr.entries()]
    .map(([pr, runs]) => {
      const sorted = [...runs].sort((a, b) => chronological(a, b) || a.attempt - b.attempt);
      const first = sorted[0]!;
      const index = sorted.findIndex(isGreen);
      const green = index >= 0 ? sorted[index]! : null;
      const end = green
        ? Math.max(
            ...green.jobs.filter((j) => j.completed_at).map((j) => Date.parse(j.completed_at!)),
          )
        : null;
      const green_at = end !== null && Number.isFinite(end) ? new Date(end).toISOString() : null;
      return {
        pr,
        first_run_at: first.created_at,
        green_at,
        hours: green_at
          ? Math.round(((Date.parse(green_at) - Date.parse(first.created_at)) / 3_600_000) * 10) /
            10
          : null,
        attempts: index >= 0 ? index + 1 : sorted.length,
      };
    })
    .sort((a, b) => a.pr - b.pr);
}

// ---------- parity, mutations, chaos, quarantine ----------

export interface ParityHealth {
  run_id: number;
  created_at: string;
  /** The parity job (all three platforms' traces). */
  job: string | null;
  /** Each e2e job's own parity step. */
  platforms: Record<Platform, string | null>;
}

export function parityHealth(records: readonly CiRecord[]): ParityHealth | null {
  const withParity = records
    .filter((r) => isMeasured(r) && isMain(r))
    .filter((r) =>
      r.jobs.some(
        (j) =>
          j.steps.some((s) => s.name.startsWith('Migration parity')) || DOWNSTREAM[1]!.test(j.name),
      ),
    )
    .sort((a, b) => chronological(b, a) || b.attempt - a.attempt);
  const r = withParity[0];
  if (!r) return null;
  const platforms = {} as Record<Platform, string | null>;
  for (const p of PLATFORMS) {
    platforms[p] =
      jobOfPlatform(r, p)?.steps.find((s) => s.name.startsWith('Migration parity'))?.conclusion ??
      null;
  }
  return {
    run_id: r.run_id,
    created_at: r.created_at,
    job: r.jobs.find((j) => DOWNSTREAM[1]!.test(j.name))?.conclusion ?? null,
    platforms,
  };
}

export interface MutationRun {
  run_id: number;
  mutation: string;
  created_at: string;
  conclusion: string | null;
  /** The planted bug made the iOS UI tests fail, as it must. */
  caught: boolean;
}

export function mutationRuns(records: readonly CiRecord[]): MutationRun[] {
  return records
    .filter((r) => r.mutation !== null)
    .map((r) => {
      const conclusion = jobOfPlatform(r, 'ios')?.conclusion ?? null;
      return {
        run_id: r.run_id,
        mutation: r.mutation!,
        created_at: r.created_at,
        conclusion,
        caught: conclusion === 'failure',
      };
    })
    .sort((a, b) => chronological(b, a));
}

export interface ChaosView {
  latest: ChaosRecord | null;
  /** Scheduled (nightly) runs that failed in a row, counted from the newest. */
  consecutiveNightlyFailures: number;
  nightlyRuns: number;
  /** CH-003's p95, oldest first. */
  ch003: { at: string; p95_ms: number }[];
}

export const chaosFailed = (r: ChaosRecord): boolean =>
  r.job_conclusion !== null
    ? r.job_conclusion === 'failure'
    : r.experiments.some((e) => e.verdict !== 'pass');

export function chaosView(records: readonly ChaosRecord[]): ChaosView {
  const newest = [...records].sort((a, b) => chronological(b, a) || b.attempt - a.attempt);
  const nightly = newest.filter((r) => r.event === 'schedule');
  let streak = 0;
  for (const r of nightly) {
    if (!chaosFailed(r)) break;
    streak += 1;
  }
  return {
    latest: newest[0] ?? null,
    consecutiveNightlyFailures: streak,
    nightlyRuns: nightly.length,
    ch003: [...newest]
      .reverse()
      .filter((r) => r.ch003_p95_ms !== null)
      .map((r) => ({ at: r.created_at, p95_ms: r.ch003_p95_ms! })),
  };
}

export interface QuarantineView {
  entries: (QuarantineEntry & { days_left: number; expired: boolean })[];
  /** Tests that flaked in the window and no quarantine entry covers (a test without a scenario id cannot be quarantined). */
  flakyNotQuarantined: FlakeStat[];
}

export function quarantineView(
  entries: readonly QuarantineEntry[],
  flakes: readonly FlakeStat[],
  now: Date,
): QuarantineView {
  const today = now.toISOString().slice(0, 10);
  return {
    entries: entries.map((e) => {
      const days_left = daysBetween(`${today}T00:00:00Z`, `${e.expires}T00:00:00Z`);
      return { ...e, days_left, expired: days_left < 0 };
    }),
    flakyNotQuarantined: flakes.filter(
      (f) =>
        f.kind === 'test' &&
        f.flaky > 0 &&
        !entries.some((e) => e.scenario === f.scenario && e.platform === f.platform),
    ),
  };
}
