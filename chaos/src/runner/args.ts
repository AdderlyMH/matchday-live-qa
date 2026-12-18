/** Command-line options of `npm run chaos`. */
export interface RunOptions {
  /**
   * Experiment ids (CH-003) or prefixes (CH-1: every browser experiment, CH-0:
   * every protocol experiment, CH-10: CH-100 to CH-109); empty runs all.
   */
  ids: string[];
  /** Runs of the selected experiments, one after another, on the same stack. */
  repeat: number;
  /** Use the stack that is already up (`npm run chaos:up`) and leave it up. */
  keepStack: boolean;
  /** Only clear leftover toxics (POST /reset) and exit. */
  clear: boolean;
  /** A previous run's summary.json, compared in the summary (CI fetches it). */
  previous?: string;
  help: boolean;
}

export const USAGE = `Usage: npm run chaos -- [CH-001 CH-1 …] [--repeat N] [--keep-stack] [--previous FILE]
       npm run chaos:clear

  CH-nnn          run only these experiments (default: all)
  CH-n, CH-nn     every experiment whose id starts so: CH-0 the protocol
                  experiments, CH-1 the browser experiments (real tv-web)
  --repeat N      run them N times on the same stack (flakiness check), 1..20
  --keep-stack    use the stack started with npm run chaos:up, and leave it up
  --previous FILE a previous run's summary.json: the summary shows both results
  --clear         remove every toxic and re-enable every proxy, then exit
  -h, --help      this text

Reports: chaos/reports (summary.md, junit-*.xml, results/, memory.json, logs on failure).`;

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
    } else if (arg === '--previous' || arg.startsWith('--previous=')) {
      const value = arg.includes('=') ? arg.slice('--previous='.length) : argv[(i += 1)];
      if (!value) throw new UsageError('--previous needs a file');
      options.previous = value;
    } else if (/^CH-\d{1,3}$/i.test(arg)) {
      const id = arg.toUpperCase();
      if (!['0', '1'].includes(id.charAt(3))) {
        throw new UsageError(`${id}: experiment ids start with CH-0 (protocol) or CH-1 (browser)`);
      }
      if (!options.ids.includes(id)) options.ids.push(id);
    } else throw new UsageError(`unknown argument ${arg}`);
  }
  return options;
}

/**
 * A regular expression source for an id (exact) or a prefix (CH-1 -> CH-1 and
 * two digits). No backslash: on Windows Jest rewrites a backslash in a path
 * pattern that is not followed by a regex metacharacter as a path separator,
 * so `\d` would match nothing there; `[0-9]` means the same everywhere.
 */
export function idPattern(id: string): string {
  const digits = id.slice(3);
  return digits.length === 3 ? id : `CH-${digits}[0-9]{${3 - digits.length}}`;
}

/** Jest arguments that select the experiments by id (file prefix and test title prefix). */
export function selectionArgs(ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const group = ids.map(idPattern).join('|');
  return [
    '--testPathPatterns',
    `experiments[\\\\/](${group})-`,
    '--testNamePattern',
    `^(${group}):`,
  ];
}

/** The protocol experiments (CH-0nn) and the browser experiments (CH-1nn) run as separate Jest batches. */
export interface Batch {
  name: 'protocol' | 'browser';
  /** Jest config file, in chaos/. */
  config: string;
  /** The ids of this batch to run; empty: all of them. */
  ids: string[];
}

export function batchesFor(ids: readonly string[]): Batch[] {
  const batches: Batch[] = [
    { name: 'protocol', config: 'jest.experiments.config.js', ids: [] },
    { name: 'browser', config: 'jest.browser.config.js', ids: [] },
  ];
  if (ids.length === 0) return batches;
  const protocol = ids.filter((id) => id.charAt(3) === '0');
  const browser = ids.filter((id) => id.charAt(3) === '1');
  return [
    ...(protocol.length > 0 ? [{ ...batches[0]!, ids: protocol }] : []),
    ...(browser.length > 0 ? [{ ...batches[1]!, ids: browser }] : []),
  ];
}
