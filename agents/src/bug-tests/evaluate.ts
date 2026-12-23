/** The eval: asks once per bug, judges every generated test, scores against the bar (docs/adr/0019). */
import type { TriageModel } from '../model';
import { ModelError } from '../model';
import type { Untested } from './answer';
import { readBugAnswer } from './answer';
import { BUG_BAR } from './bar';
import type { Bug } from './bugs';
import { applyPatch, scenariosFor } from './bugs';
import type { HandWritten, SiblingBaseline } from './hand-written';
import type { Verdict } from './judge';
import { judgeTests } from './judge';
import { mapPool } from './pool';
import { bugInput, buildBugPrompt } from './prompt';
import type { Sandbox } from './sandbox';

/** Calls at the same time. Each bug is asked once, whatever happens. */
const CALLS_AT_ONCE = 4;

export interface RawAnswer {
  id: string;
  text: string;
  cost_usd: number | null;
  duration_ms: number | null;
}
export interface Asked {
  answers: RawAnswer[];
  calls: number;
  /** Why it stopped early. */
  stopped: string | null;
}

/** A failed call (a usage limit, no sign-in) stops the rest from starting; the answers so far are kept. */
export async function askBugs(
  bugs: readonly Bug[],
  repoRoot: string,
  model: TriageModel,
  out: (line: string) => void,
): Promise<Asked> {
  const answers: RawAnswer[] = [];
  let calls = 0;
  let stopped: string | null = null;
  await mapPool(CALLS_AT_ONCE, bugs, async (bug) => {
    if (stopped !== null) return;
    calls++;
    try {
      const reply = await model.ask(buildBugPrompt(bugInput(repoRoot, bug)));
      answers.push({ id: bug.id, ...reply });
      out(`  asked ${bug.id}: ${reply.text.length} characters`);
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      stopped ??= `${bug.id}: ${error.kind}: ${error.message}`;
    }
  });
  const order = bugs.map((b) => b.id);
  answers.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return { answers, calls, stopped };
}

export interface BugResult {
  id: string;
  split: Bug['split'];
  risks: string[];
  report: string;
  /** Why the whole answer was thrown away. */
  rejected: string | null;
  verdicts: Verdict[];
  untested: Untested[];
  siblings: SiblingBaseline[];
  /** From the test plan, not from the model: the scenarios with one of this bug's risks. */
  scenarios: string[];
}

export async function judgeAnswer(
  bug: Bug,
  text: string,
  repoRoot: string,
  sandbox: Sandbox,
  baseline: HandWritten,
): Promise<BugResult> {
  const answer = readBugAnswer(text);
  return {
    id: bug.id,
    split: bug.split,
    risks: bug.risks,
    report: bug.report,
    rejected: answer.ok ? null : answer.problem,
    verdicts: answer.ok
      ? await judgeTests(sandbox, {
          name: bug.id,
          tests: answer.tests,
          bug: applyPatch(repoRoot, bug.patch),
          siblings: bug.siblings.map((s) => applyPatch(repoRoot, s.patch)),
        })
      : [],
    untested: answer.ok ? answer.untested : [],
    siblings: baseline.siblings[bug.id] ?? [],
    scenarios: scenariosFor(repoRoot, bug.risks),
  };
}

export const isCaught = (r: BugResult): boolean => r.verdicts.some((v) => v.valid);

/** Sibling faults a valid generated test catches and the hand-written tests of this bug do not. */
export function beyond(r: BugResult): SiblingBaseline[] {
  return r.siblings.filter(
    (s, i) => !s.own && r.verdicts.some((v) => v.valid && v.siblings[i] === true),
  );
}

export function scoreBugs(results: readonly BugResult[]) {
  const holdout = results.filter((r) => r.split === 'holdout');
  const all = results.flatMap((r) => r.verdicts);
  return {
    bugs: results.length,
    caught: results.filter(isCaught).length,
    holdout: holdout.length,
    holdout_caught: holdout.filter(isCaught).length,
    generated: all.length,
    valid: all.filter((v) => v.valid).length,
    failed_on_fixed: all.filter((v) => v.fixed_passes === 0).length,
    flaky: all.filter((v) => v.flaky).length,
    rejected: results.filter((r) => r.rejected !== null).length,
  };
}

export interface BugReport {
  model: string;
  prompt_id: string;
  /** Every bug was asked and judged. */
  complete: boolean;
  stopped: string | null;
  calls: number;
  cost_usd: number;
  results: BugResult[];
}
export interface BarCheck {
  name: string;
  value: string;
  bar: string;
  ok: boolean;
}

export function judgeBar(report: Pick<BugReport, 'complete' | 'results'>): {
  verdict: 'passed' | 'failed' | 'not decided';
  checks: BarCheck[];
} {
  const s = scoreBugs(report.results);
  const share = (n: number) => (s.generated === 0 ? 0 : n / s.generated);
  const rate = (n: number) => `${share(n).toFixed(2)} (${n} of ${s.generated})`;
  const checks: BarCheck[] = [
    {
      name: 'bugs caught',
      value: `${s.caught} of ${s.bugs}`,
      bar: `at least ${BUG_BAR.caught_min}`,
      ok: s.caught >= BUG_BAR.caught_min,
    },
    {
      name: 'held-out bugs caught',
      value: `${s.holdout_caught} of ${s.holdout}`,
      bar: `at least ${BUG_BAR.holdout_caught_min}`,
      ok: s.holdout_caught >= BUG_BAR.holdout_caught_min,
    },
    {
      name: 'valid tests, of those generated',
      value: rate(s.valid),
      bar: `at least ${BUG_BAR.valid_rate_min.toFixed(2)}`,
      ok: share(s.valid) >= BUG_BAR.valid_rate_min,
    },
    {
      name: 'tests that fail on the fixed code',
      value: rate(s.failed_on_fixed),
      bar: `at most ${BUG_BAR.failed_on_fixed_rate_max.toFixed(2)}`,
      ok: share(s.failed_on_fixed) <= BUG_BAR.failed_on_fixed_rate_max,
    },
    {
      name: 'flaky tests',
      value: String(s.flaky),
      bar: `at most ${BUG_BAR.flaky_max}`,
      ok: s.flaky <= BUG_BAR.flaky_max,
    },
  ];
  const verdict = !report.complete
    ? 'not decided'
    : checks.every((c) => c.ok)
      ? 'passed'
      : 'failed';
  return { verdict, checks };
}
