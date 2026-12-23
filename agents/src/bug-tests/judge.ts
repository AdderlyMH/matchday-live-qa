/**
 * Whether a generated test counts (docs/adr/0019): it passes on the fixed
 * code 3 times, fails on the bug with an assertion, and meets the test rules.
 * Every run is a container of its own.
 */
import type { GeneratedTest } from './answer';
import { CONTAINERS, mapPool } from './pool';
import { staticProblems, textProblems } from './rules';
import type { RanTest, Sandbox } from './sandbox';
import { readJest } from './sandbox';

export const FIXED_RUNS = 3;

export interface Verdict {
  /** Relative to tv-web, in the sandbox. */
  file: string;
  title: string;
  reason: string;
  code: string;
  /** Why it does not count. Empty: valid. */
  problems: string[];
  valid: boolean;
  fixed_passes: number;
  /** Passed some, not all, of the runs on the fixed code. */
  flaky: boolean;
  /** Failed on the bug with an assertion; null when there was no bug to run on. */
  caught: boolean | null;
  /** What it said on the bug. */
  bug_message: string;
  /** Per sibling fault: caught with an assertion. Only tried with a valid test. */
  siblings: boolean[];
}

type Files = Record<string, string>;
export interface JudgeJob {
  name: string;
  tests: readonly GeneratedTest[];
  /** The source with the bug; null when nobody has a patch for it. */
  bug: Files | null;
  siblings: readonly Files[];
}

type Run = { ok: true; test: RanTest } | { ok: false; why: string };

async function runOne(sandbox: Sandbox, source: Files, file: string, code: string): Promise<Run> {
  const read = readJest(await sandbox.jest({ ...source, [`tv-web/${file}`]: code }, [file]));
  if (read.kind === 'broken') return { ok: false, why: read.why };
  if (read.tests.length !== 1)
    return { ok: false, why: `${read.tests.length} tests in one file, not one` };
  return { ok: true, test: read.tests[0]! };
}

const said = (run: Run): string => (run.ok ? run.test.message : run.why);
const firstLine = (text: string): string => text.split('\n')[0]!.slice(0, 200);
const caughtBy = (run: Run): boolean => run.ok && run.test.assertion;

export async function judgeTests(sandbox: Sandbox, job: JudgeJob): Promise<Verdict[]> {
  const files = job.tests.map((_, i) => `test/generated/${job.name}-${i + 1}.test.tsx`);
  if (files.length === 0) return [];

  const sources: Files[] = [
    ...Array.from({ length: FIXED_RUNS }, () => ({})),
    ...(job.bug ? [job.bug] : []),
  ];
  const plan = files.flatMap((file, i) => sources.map((source) => ({ file, i, source })));
  const [checked, runs] = await Promise.all([
    // One file at a time: with a syntax error in one file, tsc reports no type error of the others.
    mapPool(CONTAINERS, files, async (file, i) => {
      const code = job.tests[i]!.code;
      return staticProblems(await sandbox.static({ [`tv-web/${file}`]: code }, [file]), [file]);
    }),
    mapPool(CONTAINERS, plan, (p) => runOne(sandbox, p.source, p.file, job.tests[p.i]!.code)),
  ]);

  const verdicts = files.map((file, i): Verdict => {
    const { reason, code } = job.tests[i]!;
    const mine = runs.slice(i * sources.length, (i + 1) * sources.length);
    const fixed = mine.slice(0, FIXED_RUNS);
    const onBug = job.bug ? mine[FIXED_RUNS]! : null;
    const passes = fixed.filter((r) => r.ok && r.test.passed).length;
    const problems = [...textProblems(code), ...checked[i]![file]!];
    if (passes < FIXED_RUNS) {
      const failure = fixed.find((r) => !(r.ok && r.test.passed))!;
      problems.push(
        `fails on the fixed code (${FIXED_RUNS - passes} of ${FIXED_RUNS} runs): ${firstLine(said(failure))}`,
      );
    }
    if (!onBug) problems.push('not run on the bug: there is no patch that brings it back');
    else if (onBug.ok && onBug.test.passed) problems.push('passes on the bug');
    else if (!caughtBy(onBug))
      problems.push(`fails on the bug, but not with an assertion: ${firstLine(said(onBug))}`);
    const title = mine.flatMap((r) => (r.ok ? [r.test.title] : []))[0] ?? '(did not run)';
    return {
      file,
      title,
      reason,
      code,
      problems,
      valid: problems.length === 0,
      fixed_passes: passes,
      flaky: passes > 0 && passes < FIXED_RUNS,
      caught: onBug && caughtBy(onBug),
      bug_message: onBug ? said(onBug) : '',
      siblings: [],
    };
  });

  const tries = verdicts.filter((v) => v.valid).flatMap((v) => job.siblings.map((s) => ({ v, s })));
  const caught = await mapPool(CONTAINERS, tries, async ({ v, s }) =>
    caughtBy(await runOne(sandbox, s, v.file, v.code)),
  );
  tries.forEach(({ v }, i) => v.siblings.push(caught[i]!));
  return verdicts;
}
