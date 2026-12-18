/** Command-line options of `npm run chaos`. */
export interface RunOptions {
  /** Experiment ids to run (CH-003 …); empty runs all. */
  ids: string[];
  /** Runs of the selected experiments, one after another, on the same stack. */
  repeat: number;
  /** Use the stack that is already up (`npm run chaos:up`) and leave it up. */
  keepStack: boolean;
  /** Only clear leftover toxics (POST /reset) and exit. */
  clear: boolean;
  help: boolean;
}

export const USAGE = `Usage: npm run chaos -- [CH-001 CH-003 …] [--repeat N] [--keep-stack]
       npm run chaos:clear

  CH-nnn        run only these experiments (default: all)
  --repeat N    run them N times on the same stack (flakiness check), 1..20
  --keep-stack  use the stack started with npm run chaos:up, and leave it up
  --clear       remove every toxic and re-enable every proxy, then exit
  -h, --help    this text

Reports: chaos/reports (summary.md, junit-<n>.xml, results/, logs on failure).`;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export function parseArgs(argv: readonly string[]): RunOptions {
  const options: RunOptions = { ids: [], repeat: 1, keepStack: false, clear: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '--keep-stack') options.keepStack = true;
    else if (arg === '--clear') options.clear = true;
    else if (arg === '--repeat' || arg.startsWith('--repeat=')) {
      const value = arg.includes('=') ? arg.slice('--repeat='.length) : argv[(i += 1)];
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 20)
        throw new UsageError(`--repeat needs a whole number 1..20, got ${String(value)}`);
      options.repeat = n;
    } else if (/^CH-\d{3}$/i.test(arg)) {
      const id = arg.toUpperCase();
      if (!options.ids.includes(id)) options.ids.push(id);
    } else throw new UsageError(`unknown argument ${arg}`);
  }
  return options;
}

/** Jest arguments that select the experiments by id (file prefix and test title prefix). */
export function selectionArgs(ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const group = ids.join('|');
  return [
    '--testPathPatterns',
    `experiments[\\\\/](${group})-`,
    '--testNamePattern',
    `^(${group}):`,
  ];
}
