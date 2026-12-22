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
  /**
   * A job failure's lines (its annotations and log lines; one line for a
   * test). A line can name the test it is about: see testOfLine.
   */
  lines: string[];
  /** The tests the lines name (a job failure without JUnit: a backfill, or no report). */
  tests_in_message: string[];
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

/**
 * A failure line that starts with a test name: XCTest's annotation
 * ("test_FLAG_001_..., failed - ..."), also as the runner's error line
 * ("##[error] test_..."), and xcodebuild's "-[Module.Class test_...]". A
 * test name has an underscore, so "Executed 2 tests, with ..." and
 * "Error, ..." name nothing.
 */
const LEADING_TEST = /^(?:##\[error\]\s*)?([A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+)(?:\(\))?,\s/;
const XCODEBUILD_TEST = /-\[[\w.]+ ([A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+)\]/;

export function testOfLine(line: string): string | null {
  return LEADING_TEST.exec(line)?.[1] ?? XCODEBUILD_TEST.exec(line)?.[1] ?? null;
}

export function testsInLines(lines: readonly string[]): string[] {
  return [...new Set(lines.map(testOfLine).filter((t): t is string => t !== null))];
}

/**
 * The test and message filters of a rule or label. A failure with no test
 * (a failed job) matches a test filter through a line that names the test,
 * and the message filter must then match that same line: one test never
 * borrows another one's message.
 */
function testAndMessage(
  test: string | undefined,
  message: string | undefined,
  failure: FailureFacts,
): boolean {
  if (test === undefined || failure.test !== null)
    return matches(test, failure.test) && matches(message, failure.message);
  return failure.lines.some((line) => {
    const name = testOfLine(line);
    return name !== null && matches(test, name) && matches(message, line);
  });
}

/** The first classification rule whose every field matches, or null ("unlabelled, needs a human"). */
export function classify(failure: FailureFacts, rules: readonly Rule[]): Suspected | null {
  for (const rule of rules) {
    const m = rule.match;
    if (m.kind !== undefined && m.kind !== failure.kind) continue;
    if (m.platform !== undefined && m.platform !== failure.platform) continue;
    if (m.first_in_report !== undefined && m.first_in_report !== (failure.index === 1)) continue;
    if (!matches(m.job, failure.job)) continue;
    if (!matches(m.step, failure.step)) continue;
    if (!testAndMessage(m.test, m.message, failure)) continue;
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
      return matches(l.job, failure.job) && testAndMessage(l.test, l.message, failure);
    }) ?? null
  );
}
