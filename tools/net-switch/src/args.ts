/**
 * Command-line options of the net-switch CLI. Pure: no I/O, so every rule is
 * unit-tested.
 */

export interface Target {
  host: string;
  port: number;
}

export interface NetSwitchOptions {
  /** Where the proxies and the control server listen. Always 127.0.0.1: the emulator reaches it as 10.0.2.2. */
  host: string;
  livePort: number;
  liveTarget: Target;
  votePort: number;
  voteTarget: Target;
  controlPort: number;
}

export const DEFAULT_OPTIONS: NetSwitchOptions = {
  host: '127.0.0.1',
  livePort: 5000,
  liveTarget: { host: '127.0.0.1', port: 4000 },
  votePort: 5100,
  voteTarget: { host: '127.0.0.1', port: 4100 },
  controlPort: 5900,
};

export const USAGE = `Usage: net-switch [options]

Starts two switchable TCP proxies (live-sim and vote-service) and an HTTP
control server, all on 127.0.0.1. An Android emulator reaches them as 10.0.2.2.

Options (defaults in brackets):
  --live-port <port>         live-sim proxy port [5000]
  --live-target <host:port>  live-sim address [127.0.0.1:4000]
  --vote-port <port>         vote-service proxy port [5100]
  --vote-target <host:port>  vote-service address [127.0.0.1:4100]
  --control-port <port>      control server port [5900]
  -h, --help                 this text

Control API: GET /state, POST /down (cut every connection and refuse new
ones), POST /up. Each answers the state of both proxies as JSON.
Stops on SIGINT or SIGTERM.`;

export type ParseResult =
  | { kind: 'run'; options: NetSwitchOptions }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

function port(flag: string, value: string): number | string {
  const n = Number(value);
  return /^\d+$/.test(value) && n <= 65535 ? n : `${flag} must be a port (0-65535): ${value}`;
}

function target(flag: string, value: string): Target | string {
  const match = /^([^:\s]+):(\d+)$/.exec(value);
  const p = match ? Number(match[2]) : NaN;
  if (!match || p > 65535) return `${flag} must be host:port: ${value}`;
  return { host: match[1]!, port: p };
}

export function parseArgs(argv: readonly string[]): ParseResult {
  const options: NetSwitchOptions = { ...DEFAULT_OPTIONS };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') return { kind: 'help' };
    const eq = arg.indexOf('=');
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const known = [
      '--live-port',
      '--live-target',
      '--vote-port',
      '--vote-target',
      '--control-port',
    ];
    if (!known.includes(flag)) return { kind: 'error', message: `unknown option: ${arg}` };
    let value: string;
    if (eq >= 0) {
      value = arg.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next === undefined) return { kind: 'error', message: `${flag} needs a value` };
      value = next;
      i += 1;
    }
    const parsed = flag.endsWith('-target') ? target(flag, value) : port(flag, value);
    if (typeof parsed === 'string') return { kind: 'error', message: parsed };
    if (flag === '--live-port') options.livePort = parsed as number;
    else if (flag === '--vote-port') options.votePort = parsed as number;
    else if (flag === '--control-port') options.controlPort = parsed as number;
    else if (flag === '--live-target') options.liveTarget = parsed as Target;
    else options.voteTarget = parsed as Target;
  }
  return { kind: 'run', options };
}
