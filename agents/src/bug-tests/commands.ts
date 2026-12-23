/**
 * The command line of the bug-to-tests agent (main.ts wires it to the process):
 *
 *   check                                          Docker only: the sandbox holds, every bug is there, the hand-written tests catch it
 *   eval     [--model <m>] [--run]                 the whole set, one call per bug. Without --run: only says so
 *   judge    --answers <answers.json>              judges kept answers again, without a call
 *   generate --report <file> --files <a,b> [--patch <p>] [--model <m>] [--run]
 *                                                  one new bug report, one call
 *   check-cli [--model <m>]                        what Claude Code sends, against a local stub (no quota)
 *
 * Everything is written to reports/bug-tests/. Nothing writes to a test suite.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import type { CliCheck } from '../check-cli';
import { DEFAULT_MODEL, parseArgs } from '../commands';
import type { TriageModel } from '../model';
import { readBugAnswer } from './answer';
import { MAX_FULL_EVALS } from './bar';
import type { Bug } from './bugs';
import { applyPatch, loadBugs, sourceFile } from './bugs';
import type { Asked, BugReport, BugResult } from './evaluate';
import { askBugs, judgeAnswer, judgeBar } from './evaluate';
import type { HandWritten } from './hand-written';
import { handWritten } from './hand-written';
import { judgeTests } from './judge';
import { BUG_PROMPT_ID, bugInput, buildBugPrompt } from './prompt';
import { renderBug, renderBugEval, REVIEW_NOTE } from './report';
import type { Sandbox } from './sandbox';
import { readJest } from './sandbox';

export interface BugDeps {
  now: Date;
  out: (line: string) => void;
  repoRoot: string;
  /** reports/bug-tests */
  reportsDir: string;
  makeModel: (name: string) => TriageModel;
  sandbox: Sandbox;
  checkCli: (model: string) => Promise<CliCheck[]>;
}
type Args = ReturnType<typeof parseArgs>['args'];

const text = (args: Args, key: string): string | null => {
  const value = args.get(key);
  return typeof value === 'string' && value !== '' ? value : null;
};
const needed = (args: Args, key: string): string => {
  const value = text(args, key);
  if (value === null) throw new Error(`--${key} is required`);
  return value;
};
function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}
const stamp = (now: Date) => now.toISOString().replace(/[:.]/g, '-');
const readText = (file: string) => readFileSync(file, 'utf8');

const answersSchema = z.object({
  model: z.string(),
  prompt_id: z.string(),
  complete: z.boolean(),
  calls: z.number(),
  stopped: z.string().nullable(),
  answers: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      cost_usd: z.number().nullable(),
      duration_ms: z.number().nullable(),
    }),
  ),
});
type Answers = z.infer<typeof answersSchema>;

/** Full evals already made, by the answers they left: only those used calls. */
function fullEvals(dir: string): number {
  if (!existsSync(dir)) return 0;
  return readdirSync(dir)
    .filter((d) => d.startsWith('eval-'))
    .map((d) => join(dir, d, 'answers.json'))
    .filter((f) => existsSync(f))
    .filter((f) => (JSON.parse(readText(f)) as { complete?: boolean }).complete === true).length;
}

const ISOLATION = 'agents/sandbox/isolation.test.ts';

/** Builds the image and proves, before anything generated runs, that the sandbox and the eval set hold. */
async function preflight(deps: BugDeps, bugs: readonly Bug[]): Promise<HandWritten> {
  deps.out(`sandbox image: ${(await deps.sandbox.prepare()).slice(0, 19)}`);
  const probe = 'test/generated/isolation.test.ts';
  const code = readText(join(deps.repoRoot, ISOLATION));
  const isolation = readJest(await deps.sandbox.jest({ [`tv-web/${probe}`]: code }, [probe]));
  const escaped =
    isolation.kind === 'broken'
      ? [`the isolation test did not run: ${isolation.why}`]
      : isolation.tests.filter((t) => !t.passed).map((t) => `${t.title}: ${t.message}`);
  if (escaped.length > 0) return { problems: escaped.map((e) => `sandbox: ${e}`), siblings: {} };
  deps.out('sandbox: isolated');
  return handWritten(deps.sandbox, deps.repoRoot, bugs);
}

async function checkCommand(deps: BugDeps): Promise<number> {
  const bugs = loadBugs(deps.repoRoot);
  const { problems, siblings } = await preflight(deps, bugs);
  for (const p of problems) deps.out(`FAILED ${p}`);
  if (problems.length > 0) return 1;
  deps.out(`${bugs.length} bugs: the hand-written tests pass on the fixed code and catch each one`);
  for (const [id, list] of Object.entries(siblings))
    for (const s of list) {
      const by = s.own ? 'its own tests' : s.suite ? 'other tests only' : 'NO hand-written test';
      deps.out(`  ${id}, sibling fault caught by ${by}: ${s.what}`);
    }
  return 0;
}

async function judgeAll(
  dir: string,
  kept: Answers,
  bugs: readonly Bug[],
  baseline: HandWritten,
  deps: BugDeps,
): Promise<number> {
  const results: BugResult[] = [];
  for (const bug of bugs) {
    const answer = kept.answers.find((a) => a.id === bug.id);
    if (!answer) continue;
    results.push(await judgeAnswer(bug, answer.text, deps.repoRoot, deps.sandbox, baseline));
    deps.out(`  judged ${bug.id}`);
  }
  const report: BugReport = {
    model: kept.model,
    prompt_id: kept.prompt_id,
    complete: kept.complete,
    stopped: kept.stopped,
    calls: kept.calls,
    cost_usd: kept.answers.reduce((sum, a) => sum + (a.cost_usd ?? 0), 0),
    results,
  };
  writeTests(dir, results);
  const markdown = renderBugEval(report);
  write(join(dir, 'report.md'), markdown);
  write(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  deps.out(markdown.split('\n## Each test')[0]!);
  deps.out(`report: ${join(dir, 'report.md')}`);
  return judgeBar(report).verdict === 'passed' ? 0 : 1;
}

function writeTests(dir: string, results: readonly Pick<BugResult, 'verdicts'>[]): void {
  for (const v of results.flatMap((r) => r.verdicts))
    write(join(dir, 'tests', basename(v.file)), v.code);
}

async function evalCommand(args: Args, deps: BugDeps): Promise<number> {
  const bugs = loadBugs(deps.repoRoot);
  const name = text(args, 'model') ?? DEFAULT_MODEL;
  const done = fullEvals(deps.reportsDir);
  deps.out(
    `eval set: ${bugs.length} bugs (${bugs.filter((b) => b.split === 'holdout').length} held out). Prompt ${BUG_PROMPT_ID}. Full evals made: ${done} of at most ${MAX_FULL_EVALS}.`,
  );
  if (args.get('run') !== true) {
    deps.out(
      `DRY RUN: no call made. With --run: ${bugs.length} calls to ${name} on your plan, one per bug, no retries.`,
    );
    return 0;
  }
  if (done >= MAX_FULL_EVALS) {
    deps.out(`refused: ${done} full evals were made, and ADR 0019 allows ${MAX_FULL_EVALS}`);
    return 1;
  }
  const baseline = await preflight(deps, bugs);
  if (baseline.problems.length > 0) {
    for (const p of baseline.problems) deps.out(`FAILED ${p}`);
    deps.out('no call was made: the eval set or the sandbox does not hold');
    return 1;
  }
  const asked: Asked = await askBugs(bugs, deps.repoRoot, deps.makeModel(name), deps.out);
  const kept: Answers = {
    model: name,
    prompt_id: BUG_PROMPT_ID,
    complete: asked.answers.length === bugs.length,
    ...asked,
  };
  const dir = join(deps.reportsDir, `eval-${stamp(deps.now)}`);
  // Before judging: a crash there must not cost the calls.
  write(join(dir, 'answers.json'), `${JSON.stringify(kept, null, 2)}\n`);
  if (kept.stopped !== null) deps.out(`stopped early: ${JSON.stringify(kept.stopped)}`);
  return judgeAll(dir, kept, bugs, baseline, deps);
}

async function judgeCommand(args: Args, deps: BugDeps): Promise<number> {
  const file = resolve(needed(args, 'answers'));
  const kept = answersSchema.parse(JSON.parse(readText(file)));
  const bugs = loadBugs(deps.repoRoot);
  const baseline = await preflight(deps, bugs);
  for (const p of baseline.problems) deps.out(`FAILED ${p}`);
  if (baseline.problems.length > 0) return 1;
  return judgeAll(dirname(file), kept, bugs, baseline, deps);
}

async function generateCommand(args: Args, deps: BugDeps): Promise<number> {
  const reportFile = resolve(needed(args, 'report'));
  const bug = {
    report: readText(reportFile).trim(),
    files: needed(args, 'files').split(',').map(sourceFile),
  };
  const patch = text(args, 'patch');
  const source = patch === null ? null : applyPatch(deps.repoRoot, patch);
  const prompt = buildBugPrompt(bugInput(deps.repoRoot, bug));
  const name = text(args, 'model') ?? DEFAULT_MODEL;
  if (args.get('run') !== true) {
    deps.out(
      `DRY RUN: no call made. With --run: 1 call to ${name} (${prompt.user.length} characters).`,
    );
    return 0;
  }
  await deps.sandbox.prepare();
  const reply = await deps.makeModel(name).ask(prompt);
  const dir = join(deps.reportsDir, `generate-${stamp(deps.now)}`);
  write(join(dir, 'answer.txt'), reply.text);
  const answer = readBugAnswer(reply.text);
  const result: BugResult = {
    id: basename(reportFile).replace(/\.\w+$/, ''),
    split: 'tune',
    risks: [],
    report: bug.report,
    rejected: answer.ok ? null : answer.problem,
    verdicts: answer.ok
      ? await judgeTests(deps.sandbox, {
          name: 'generated',
          tests: answer.tests,
          bug: source,
          siblings: [],
        })
      : [],
    untested: answer.ok ? answer.untested : [],
    siblings: [],
    scenarios: [],
  };
  writeTests(dir, [result]);
  const [, ...body] = renderBug(result);
  write(join(dir, 'report.md'), `${['# Generated tests', '', REVIEW_NOTE, ...body].join('\n')}\n`);
  deps.out(`report: ${join(dir, 'report.md')}`);
  return result.verdicts.some((v) => v.valid || (source === null && v.fixed_passes > 0)) ? 0 : 1;
}

async function checkCliCommand(args: Args, deps: BugDeps): Promise<number> {
  const checks = await deps.checkCli(text(args, 'model') ?? DEFAULT_MODEL);
  for (const c of checks) deps.out(`${c.ok ? 'ok    ' : 'FAILED'} ${c.name}: ${c.detail}`);
  return checks.every((c) => c.ok) ? 0 : 1;
}

export async function runBugCommand(argv: readonly string[], deps: BugDeps): Promise<number> {
  const { command, args } = parseArgs(argv);
  switch (command) {
    case 'check':
      return checkCommand(deps);
    case 'eval':
      return evalCommand(args, deps);
    case 'judge':
      return judgeCommand(args, deps);
    case 'generate':
      return generateCommand(args, deps);
    case 'check-cli':
      return checkCliCommand(args, deps);
    default:
      deps.out('usage: bugtests check|eval|judge|generate|check-cli (see agents/README.md)');
      return command === 'help' ? 0 : 2;
  }
}
