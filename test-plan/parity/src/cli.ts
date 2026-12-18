#!/usr/bin/env node
/**
 * The parity comparer's command line. From the repo root:
 *   npm run parity                          # reports/parity/tv-web against allowed-differences.yaml
 *   npm run parity -- --platform tv-web --traces reports/parity/tv-web
 * Pairs <key>.v1.json with <key>.v2.json, prints one line per scenario and
 * every unexplained difference, writes reports/parity/<platform>-result.json
 * and -summary.md, and appends the summary to $GITHUB_STEP_SUMMARY.
 * Exit codes: 0 parity holds, 1 a difference or a stale allowed difference, 2 bad arguments or input.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { parseAllowedDifferences } from './allowed';
import { comparePairs } from './compare';
import type { PairInput, ParityResult } from './compare';
import { renderConsole, renderMarkdown } from './render';
import { parseTrace } from './trace';

export const USAGE = `Usage: parity [--platform <name>] [--traces <dir>] [--allowed <file>] [--out <dir>] [--root <dir>] [--partial]

  --platform <name>  Platform whose traces are compared (default tv-web).
  --traces <dir>     Folder with <scenario>.v1.json and <scenario>.v2.json (default <root>/reports/parity/<platform>).
  --allowed <file>   Allowed differences (default <root>/test-plan/parity/allowed-differences.yaml).
  --out <dir>        Where <platform>-result.json and <platform>-summary.md go (default <root>/reports/parity).
  --root <dir>       Repo root (default: the current folder).
  --partial          A partial run (some scenarios only): do not fail on allowed differences that explained nothing.

Exit codes: 0 parity holds, 1 a difference or a stale allowed difference, 2 bad arguments or input.
`;

export interface CliIo {
  cwd: string;
  env: Record<string, string | undefined>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const VALUE_FLAGS = ['--platform', '--traces', '--allowed', '--out', '--root'] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];

interface Args {
  values: Partial<Record<ValueFlag, string>>;
  partial: boolean;
  help: boolean;
}

function parseArgs(argv: readonly string[]): Args | string {
  const args: Args = { values: {}, partial: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--partial') args.partial = true;
    else if ((VALUE_FLAGS as readonly string[]).includes(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) return `${arg} needs a value`;
      args.values[arg as ValueFlag] = value;
      i += 1;
    } else return `unknown argument ${arg}`;
  }
  return args;
}

/** Reads every *.v1.json / *.v2.json in `dir` into pairs by key. Other files are ignored. */
export function readPairs(dir: string): PairInput[] {
  const pairs = new Map<string, PairInput>();
  for (const name of readdirSync(dir).sort()) {
    const match = /^(.+)\.(v1|v2)\.json$/.exec(name);
    if (!match) continue;
    const key = match[1]!;
    const trace = parseTrace(readFileSync(path.join(dir, name), 'utf8'), path.join(dir, name));
    const pair = pairs.get(key) ?? { key };
    pair[match[2] as 'v1' | 'v2'] = trace;
    pairs.set(key, pair);
  }
  return [...pairs.values()];
}

export function main(argv: readonly string[], io: CliIo): number {
  const args = parseArgs(argv);
  if (typeof args === 'string') {
    io.stderr(`parity: ${args}\n\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    io.stdout(USAGE);
    return 0;
  }
  const root = path.resolve(io.cwd, args.values['--root'] ?? '.');
  const platform = args.values['--platform'] ?? 'tv-web';
  const tracesDir = path.resolve(
    root,
    args.values['--traces'] ?? path.join('reports', 'parity', platform),
  );
  const allowedFile = path.resolve(
    root,
    args.values['--allowed'] ?? path.join('test-plan', 'parity', 'allowed-differences.yaml'),
  );
  const outDir = path.resolve(root, args.values['--out'] ?? path.join('reports', 'parity'));

  let result: ParityResult;
  try {
    if (!existsSync(tracesDir))
      throw new Error(`no trace folder ${tracesDir}: run npm run e2e first`);
    const pairs = readPairs(tracesDir);
    if (pairs.length === 0)
      throw new Error(`no *.v1.json / *.v2.json traces in ${tracesDir}: nothing to compare`);
    const allowed = parseAllowedDifferences(readFileSync(allowedFile, 'utf8'), allowedFile);
    result = comparePairs(pairs, allowed, { platform, checkUnused: !args.partial });
  } catch (error) {
    io.stderr(`parity: ${(error as Error).message}\n`);
    return 2;
  }

  io.stdout(renderConsole(platform, result));
  const markdown = renderMarkdown(platform, result);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, `${platform}-summary.md`), markdown);
  writeFileSync(
    path.join(outDir, `${platform}-result.json`),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  const summary = io.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, markdown);
  return result.ok ? 0 : 1;
}

/* c8 ignore next 9 */
if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), {
    cwd: process.cwd(),
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
}
