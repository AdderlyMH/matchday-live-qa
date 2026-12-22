/**
 * The command line (main.ts wires it to the process):
 *
 *   fetch      --run-id <id> [--attempt <n>] --out <record.json>    one run attempt's record (GITHUB_TOKEN)
 *   triage     --record <record.json> [--model <m>] [--out <json>]  one call; the suggestions, to the job summary too
 *   eval       [--split tune|holdout|all] [--limit <n>] [--model <m>] [--run]
 *                                                                   without --run: only prints how many calls it would make
 *   golden     --data <history folder>                              rebuilds agents/golden/cases and labels.json
 *   check-cli  [--model <m>]                                        what Claude Code sends, against a local stub (no quota)
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ActionsApi } from '@matchday/metrics';
import {
  ciRecordSchema,
  fetchCiRecord,
  LABELS,
  loadHistory,
  loadLabels,
  loadRules,
} from '@matchday/metrics';
import { ANSWER_FORMAT } from './answer';
import type { CliCheck } from './check-cli';
import { renderEval } from './eval-report';
import { baseline, judge, runEval } from './evaluate';
import { loadGolden, writeGolden } from './golden';
import type { TriageModel } from './model';
import { ModelError } from './model';
import { PROMPT_ID } from './prompt';
import { renderSummary } from './render';
import { triage } from './triage';

export const DEFAULT_MODEL = 'claude-sonnet-5-6';
/** Small on purpose: the whole set is asked only when the limit says so. */
export const DEFAULT_LIMIT = 3;

export interface Deps {
  env: Record<string, string | undefined>;
  now: Date;
  out: (line: string) => void;
  repoRoot: string;
  makeModel: (name: string) => TriageModel;
  makeApi: (token: string, repo: string) => ActionsApi;
  checkCli: (model: string) => Promise<CliCheck[]>;
}

type Args = Map<string, string | true>;

export function parseArgs(argv: readonly string[]): { command: string; args: Args } {
  const [command = 'help', ...rest] = argv;
  const args: Args = new Map();
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument ${key}`);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) args.set(key.slice(2), true);
    else {
      args.set(key.slice(2), next);
      i++;
    }
  }
  return { command, args };
}

function text(args: Args, key: string): string | null {
  const value = args.get(key);
  return typeof value === 'string' && value !== '' ? value : null;
}

function needed(args: Args, key: string): string {
  const value = text(args, key);
  if (value === null) throw new Error(`--${key} is required`);
  return value;
}

function whole(args: Args, key: string): number | null {
  const value = text(args, key);
  if (value === null) return null;
  if (!/^[1-9]\d{0,15}$/.test(value)) throw new Error(`--${key} must be a whole number above 0`);
  return Number(value);
}

function writeFile(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const readRecord = (file: string) => ciRecordSchema.parse(JSON.parse(readFileSync(file, 'utf8')));

async function fetchCommand(args: Args, deps: Deps): Promise<number> {
  const runId = whole(args, 'run-id');
  if (runId === null) throw new Error('--run-id is required');
  const file = needed(args, 'out');
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = deps.env;
  if (!token || !repo) throw new Error('fetch needs GITHUB_TOKEN and GITHUB_REPOSITORY');
  const record = await fetchCiRecord(
    deps.makeApi(token, repo),
    runId,
    whole(args, 'attempt'),
    deps.now,
  );
  writeFile(file, `${JSON.stringify(record)}\n`);
  deps.out(`wrote ${file}: run ${record.run_id} attempt ${record.attempt} (${record.source})`);
  for (const p of record.problems) deps.out(`  problem: ${p}`);
  return 0;
}

async function triageCommand(args: Args, deps: Deps): Promise<number> {
  const record = readRecord(needed(args, 'record'));
  const model = deps.makeModel(text(args, 'model') ?? DEFAULT_MODEL);
  let markdown: string;
  let code = 0;
  try {
    const result = await triage(record, model);
    markdown = renderSummary(record, result);
    const rejected = result.suggestions.filter((s) => s.status === 'rejected').length;
    deps.out(
      `${result.calls} call: ${result.suggestions.length - rejected} suggested, ${rejected} rejected`,
    );
    const file = text(args, 'out');
    if (file)
      writeFile(
        file,
        `${JSON.stringify({ run_id: record.run_id, attempt: record.attempt, ...result }, null, 2)}\n`,
      );
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    // Only the kind: the message can hold text of the CLI, and the summary is a public page.
    markdown = `## Triage of run ${record.run_id}, attempt ${record.attempt}\n\nNo suggestion: the call to the model failed (${error.kind}). See the step's log.\n`;
    deps.out(`the call failed: ${JSON.stringify(error.message)}`);
    code = 1;
  }
  // In GitHub Actions a printed line that starts with "::" is a workflow command: log and model
  // text goes to the summary file only.
  if (deps.env.GITHUB_STEP_SUMMARY) appendFileSync(deps.env.GITHUB_STEP_SUMMARY, markdown);
  else deps.out(markdown);
  return code;
}

async function evalCommand(args: Args, deps: Deps): Promise<number> {
  const split = text(args, 'split') ?? 'all';
  if (!['tune', 'holdout', 'all'].includes(split))
    throw new Error('--split must be tune, holdout or all');
  const limit = whole(args, 'limit') ?? DEFAULT_LIMIT;
  const name = text(args, 'model') ?? DEFAULT_MODEL;
  const golden = loadGolden(join(deps.repoRoot, 'agents', 'golden'));
  const chosen = golden.cases.filter((c) => split === 'all' || c.split === split);
  const cases = chosen.slice(0, limit);
  const injections =
    split === 'holdout' ? [] : golden.injections.slice(0, Math.max(0, limit - cases.length));
  const planned = cases.length + injections.length;
  const wholeSet = golden.cases.length + golden.injections.length;
  deps.out(
    `golden set: ${golden.cases.length} cases (${golden.cases.filter((c) => c.split === 'holdout').length} held out), ${golden.injections.length} injection case`,
  );
  deps.out(
    `this eval: split ${split}, limit ${limit}: ${planned} calls to ${name}, one per case, no retries (the whole set is ${wholeSet})`,
  );
  if (args.get('run') !== true) {
    deps.out('DRY RUN: no call made. Add --run to make the calls (they use your plan).');
    return 0;
  }
  const result = await runEval(cases, injections, deps.makeModel(name), deps.out);
  const rules = loadRules(join(deps.repoRoot, 'metrics', 'classification.yaml'));
  const report = {
    model: name,
    prompt_id: PROMPT_ID,
    answer_format: ANSWER_FORMAT,
    planned,
    calls: result.calls,
    stopped: result.stopped,
    cost_usd: result.cost_usd,
    agent: result.agent,
    baseline: baseline(result.asked, rules),
    injections: result.injections,
    complete: result.stopped === null && planned === wholeSet,
  };
  const markdown = renderEval(report);
  const base = join(
    deps.repoRoot,
    'reports',
    'triage',
    `eval-${deps.now.toISOString().replace(/[:.]/g, '-')}`,
  );
  writeFile(`${base}.md`, markdown);
  writeFile(
    `${base}.json`,
    `${JSON.stringify({ at: deps.now.toISOString(), ...report, results: result.results }, null, 2)}\n`,
  );
  deps.out('');
  deps.out(markdown);
  deps.out(`calls made: ${result.calls}. Report: ${base}.md and .json`);
  return result.stopped !== null || judge(report).verdict === 'failed' ? 1 : 0;
}

function goldenCommand(args: Args, deps: Deps): number {
  const history = loadHistory(needed(args, 'data'));
  const labels = loadLabels(join(deps.repoRoot, 'metrics', 'labels.yaml'));
  const cases = writeGolden(join(deps.repoRoot, 'agents', 'golden'), history.ci, labels);
  const found = cases.flatMap((c) => c.labels);
  deps.out(
    `${cases.length} cases from ${history.ci.length} records (${cases.filter((c) => c.split === 'holdout').length} held out)`,
  );
  for (const label of LABELS) {
    const mine = found.filter((l) => l.label === label);
    deps.out(
      `  ${label.padEnd(12)} ${mine.length} failures, ${new Set(mine.map((l) => l.diagnosis)).size} diagnoses`,
    );
  }
  return 0;
}

async function checkCliCommand(args: Args, deps: Deps): Promise<number> {
  const checks = await deps.checkCli(text(args, 'model') ?? DEFAULT_MODEL);
  for (const c of checks) deps.out(`${c.ok ? 'ok    ' : 'FAILED'} ${c.name}: ${c.detail}`);
  return checks.every((c) => c.ok) ? 0 : 1;
}

export async function runCommand(argv: readonly string[], deps: Deps): Promise<number> {
  const { command, args } = parseArgs(argv);
  switch (command) {
    case 'fetch':
      return fetchCommand(args, deps);
    case 'triage':
      return triageCommand(args, deps);
    case 'eval':
      return evalCommand(args, deps);
    case 'golden':
      return goldenCommand(args, deps);
    case 'check-cli':
      return checkCliCommand(args, deps);
    default:
      deps.out('usage: matchday-triage fetch|triage|eval|golden|check-cli (see agents/README.md)');
      return command === 'help' ? 0 : 2;
  }
}
