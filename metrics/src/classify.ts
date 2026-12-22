import type { HumanLabel, Rule } from './config';
import type { Platform, SuspectedLabel } from './types';

/** What a rule or a human label can see of one failure. */
export interface FailureFacts {
  kind: 'test' | 'job';
  platform: Platform | null;
  job: string;
  step: string | null;
  test: string | null;
  message: string;
  /** Position of the test in its platform's report (null for a job). */
  index: number | null;
  run_id: number;
  attempt: number;
  pr: number | null;
  created_at: string;
}

export interface Suspected {
  label: SuspectedLabel;
  rule: string;
  reason: string;
}

const matches = (pattern: string | undefined, value: string | null): boolean =>
  pattern === undefined || (value !== null && new RegExp(pattern, 'i').test(value));

/** The first classification rule whose every field matches, or null ("unlabelled, needs a human"). */
export function classify(failure: FailureFacts, rules: readonly Rule[]): Suspected | null {
  for (const rule of rules) {
    const m = rule.match;
    if (m.kind !== undefined && m.kind !== failure.kind) continue;
    if (m.platform !== undefined && m.platform !== failure.platform) continue;
    if (m.first_in_report !== undefined && m.first_in_report !== (failure.index === 1)) continue;
    if (!matches(m.job, failure.job)) continue;
    if (!matches(m.step, failure.step)) continue;
    if (!matches(m.test, failure.test)) continue;
    if (!matches(m.message, failure.message)) continue;
    return { label: rule.label, rule: rule.id, reason: rule.reason };
  }
  return null;
}

/** The first human label in labels.yaml that covers this failure, or null. */
export function humanLabel(
  failure: FailureFacts,
  labels: readonly HumanLabel[],
): HumanLabel | null {
  const date = failure.created_at.slice(0, 10);
  return (
    labels.find((l) => {
      if (l.run_id !== undefined && l.run_id !== failure.run_id) return false;
      if (l.attempt !== undefined && l.attempt !== failure.attempt) return false;
      if (l.pr !== undefined && l.pr !== failure.pr) return false;
      if (l.from !== undefined && date < l.from) return false;
      if (l.to !== undefined && date > l.to) return false;
      if (l.platform !== undefined && l.platform !== failure.platform) return false;
      return (
        matches(l.test, failure.test) &&
        matches(l.job, failure.job) &&
        matches(l.message, failure.message)
      );
    }) ?? null
  );
}
