/**
 * What the model sees of one failed run attempt. Built from the record's
 * facts only (metrics/src/analyse.ts, recordFailures): no label, no rule, and
 * nothing that hints at one. Left out on purpose: the run id, branch, pull
 * request, event, the mutation and the list of steps (a branch called
 * fix/..., or a step "Apply the mutation", would give the answer away).
 */
import type { CiRecord, RecordFailure } from '@matchday/metrics';
import { PLATFORMS, recordFailures, redact } from '@matchday/metrics';

export interface InputFailure {
  /** F1, F2, ...: how the answer names it. */
  id: string;
  kind: 'test' | 'job';
  platform: string | null;
  job: string;
  failed_step: string | null;
  test: string | null;
  /** 1 = the first test of the run. */
  position_in_report: number | null;
  lines: string[];
}

export interface TriageInput {
  failures: InputFailure[];
  jobs: { name: string; conclusion: string | null; failed_step: string | null; lines: string[] }[];
  tests: { platform: string; passed: number; failed: number; skipped: number }[];
}

export interface TriageCase {
  input: TriageInput;
  /** The facts behind each input failure, by id: for scoring and labels, never for the model. */
  sources: Map<string, RecordFailure>;
}

export function triageInput(record: CiRecord): TriageCase {
  const sources = new Map<string, RecordFailure>();
  const failures = recordFailures(record)
    .filter((f) => f.knock_on === null)
    .map((source, i): InputFailure => {
      const id = `F${i + 1}`;
      sources.set(id, source);
      const { facts } = source;
      return {
        id,
        kind: facts.kind,
        platform: facts.platform,
        job: facts.job,
        failed_step: facts.step,
        test: facts.test,
        position_in_report: facts.index,
        lines: facts.lines.map(redact),
      };
    });
  const ownLines = new Set(failures.filter((f) => f.kind === 'job').map((f) => f.job));
  return {
    sources,
    input: {
      failures,
      jobs: record.jobs
        .filter((j) => j.ran_in_attempt === record.attempt && j.conclusion !== 'skipped')
        .map((j) => ({
          name: j.name,
          conclusion: j.conclusion,
          failed_step: j.failed_step,
          // A failed job's lines are already in its own failure.
          lines: ownLines.has(j.name) ? [] : j.messages.map(redact),
        })),
      tests: PLATFORMS.map((platform) => {
        const mine = record.tests.filter((t) => t.platform === platform);
        const count = (result: string): number => mine.filter((t) => t.result === result).length;
        return {
          platform,
          passed: count('passed'),
          failed: count('failed'),
          skipped: count('skipped'),
        };
      }).filter((t) => t.passed + t.failed + t.skipped > 0),
    },
  };
}
