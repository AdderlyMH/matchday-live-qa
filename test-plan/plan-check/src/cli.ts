#!/usr/bin/env node
/**
 * plan-check command line. From the repo root:
 *   npm run plan-check                       # full check: scenarios + reports
 *   npm run plan-check -- --validate-only    # scenarios, quarantine and config only
 * Exit codes: 0 OK (warnings allowed), 1 the plan is broken, 2 bad arguments.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runPlanCheck } from './plan-check';
import { renderConsole, renderMarkdown, toJson } from './render';

export const USAGE = `Usage: plan-check [--validate-only] [--reports <dir>] [--out <dir>] [--root <dir>] [--config <file>]

  --validate-only   Check scenario files, quarantine.yaml and the config only; read no reports.
  --reports <dir>   JUnit folder with one subfolder per platform (default: reports_dir in the config).
  --out <dir>       Where matrix.json and matrix.md go (default: <root>/reports/plan-check).
  --root <dir>      Repo root (default: the current folder).
  --config <file>   Config file (default: <root>/test-plan/plan-check.config.yaml), for example
                    a temporary one with more active platforms. Its reports_dir is under <root>.

Exit codes: 0 OK (warnings allowed), 1 the plan is broken, 2 bad arguments.
`;

export interface CliIo {
  cwd: string;
  env: Record<string, string | undefined>;
  /** YYYY-MM-DD; default today in UTC. */
  today?: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

interface Args {
  validateOnly: boolean;
  help: boolean;
  reports?: string;
  out?: string;
  root?: string;
  config?: string;
}

function parseArgs(argv: readonly string[]): Args | string {
  const args: Args = { validateOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--validate-only') args.validateOnly = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--reports' || arg === '--out' || arg === '--root' || arg === '--config') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--'))
        return `${arg} needs a ${arg === '--config' ? 'file' : 'folder'}`;
      args[arg.slice(2) as 'reports' | 'out' | 'root' | 'config'] = value;
      i += 1;
    } else return `unknown argument ${arg}`;
  }
  return args;
}

export function main(argv: readonly string[], io: CliIo): number {
  const args = parseArgs(argv);
  if (typeof args === 'string') {
    io.stderr(`plan-check: ${args}\n\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    io.stdout(USAGE);
    return 0;
  }
  const root = path.resolve(io.cwd, args.root ?? '.');
  const result = runPlanCheck({
    root,
    validateOnly: args.validateOnly,
    today: io.today ?? new Date().toISOString().slice(0, 10),
    ...(args.reports ? { reportsDir: path.resolve(io.cwd, args.reports) } : {}),
    ...(args.config ? { configFile: path.resolve(io.cwd, args.config) } : {}),
  });

  const out = args.out ? path.resolve(io.cwd, args.out) : path.join(root, 'reports', 'plan-check');
  mkdirSync(out, { recursive: true });
  const markdown = renderMarkdown(result);
  writeFileSync(path.join(out, 'matrix.json'), `${JSON.stringify(toJson(result), null, 2)}\n`);
  writeFileSync(path.join(out, 'matrix.md'), markdown);
  const summary = io.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `${markdown}\n`);

  io.stdout(renderConsole(result));
  io.stdout(`Matrix: ${path.join(out, 'matrix.md')} and matrix.json\n`);
  return result.exitCode;
}

/* c8 ignore start -- process entry point; main() is tested */
if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), {
    cwd: process.cwd(),
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
}
/* c8 ignore stop */
