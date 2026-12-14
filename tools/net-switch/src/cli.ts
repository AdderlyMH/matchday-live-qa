/**
 * The net-switch CLI, as functions the tests drive: start the two proxies and
 * the control server, print one ready line, stop cleanly when told to.
 */
import { parseArgs, USAGE } from './args';
import type { NetSwitchOptions } from './args';
import { startNetControl } from './control';
import { SwitchableProxy } from './proxy';

export interface RunningNetSwitch {
  livePort: number;
  votePort: number;
  controlUrl: string;
  /** The one line printed when ready. */
  readyLine: string;
  close(): Promise<void>;
}

/** Starts both proxies and the control server. On any failure, closes what it started and rejects. */
export async function startNetSwitch(options: NetSwitchOptions): Promise<RunningNetSwitch> {
  const live = new SwitchableProxy('live-sim', options.liveTarget);
  const vote = new SwitchableProxy('vote-service', options.voteTarget);
  const started: { close(): Promise<void> }[] = [];
  try {
    const livePort = await live.start(options.livePort, options.host);
    started.push(live);
    const votePort = await vote.start(options.votePort, options.host);
    started.push(vote);
    const control = await startNetControl([live, vote], options.controlPort, options.host);
    started.push(control);
    const t = (x: { host: string; port: number }) => `${x.host}:${x.port}`;
    return {
      livePort,
      votePort,
      controlUrl: control.url,
      readyLine:
        `net-switch ready: live-sim ${options.host}:${livePort} -> ${t(options.liveTarget)}, ` +
        `vote-service ${options.host}:${votePort} -> ${t(options.voteTarget)}, control ${control.url}`,
      close: async () => {
        await control.close();
        await vote.close();
        await live.close();
      },
    };
  } catch (error) {
    for (const s of started.reverse()) await s.close();
    throw error;
  }
}

export interface CliIo {
  log(line: string): void;
  error(line: string): void;
  /** Registers what to do on SIGINT or SIGTERM. */
  onStop(handler: () => void): void;
}

/** Runs the CLI; resolves with the exit code once stopped (0), on bad options (2) or a start failure (1). */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.kind === 'help') {
    io.log(USAGE);
    return 0;
  }
  if (parsed.kind === 'error') {
    io.error(`net-switch: ${parsed.message}`);
    io.error(USAGE);
    return 2;
  }
  let running: RunningNetSwitch;
  try {
    running = await startNetSwitch(parsed.options);
  } catch (error) {
    io.error(`net-switch: could not start: ${(error as Error).message}`);
    return 1;
  }
  const stopped = new Promise<void>((resolve) => io.onStop(resolve));
  io.log(running.readyLine);
  await stopped;
  await running.close();
  io.log('net-switch stopped');
  return 0;
}
