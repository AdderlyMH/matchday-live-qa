/**
 * Memory while a batch runs: the chaos stack's containers (docker stats),
 * every Chrome process (tasklist on Windows, ps elsewhere) and the machine as
 * a whole (os.totalmem - os.freemem). The runner samples every few seconds and
 * keeps the peaks, so a report can say what Docker and Chrome need together.
 * Sampling is the runner's own monitoring, not a wait in a test.
 */
import { execFile } from 'node:child_process';
import os from 'node:os';
import { COMPOSE_PROJECT } from '../stack/stack';

export interface MemorySample {
  dockerMiB: number;
  chromeMiB: number;
  chromeProcesses: number;
  systemUsedMiB: number;
}

export interface MemoryPeaks extends MemorySample {
  samples: number;
  systemTotalMiB: number;
}

const UNITS: Record<string, number> = {
  B: 1 / (1024 * 1024),
  KIB: 1 / 1024,
  KB: 1 / 1024,
  MIB: 1,
  MB: 1,
  GIB: 1024,
  GB: 1024,
};

/** "123.4MiB / 7.6GiB" (docker stats MemUsage) -> 123.4 */
export function parseDockerMem(usage: string): number {
  const match = /^\s*([\d.]+)\s*([A-Za-z]+)/.exec(usage);
  if (!match) return 0;
  return Number(match[1]) * (UNITS[match[2]!.toUpperCase()] ?? 0);
}

/** `docker stats --format "{{.Name}};{{.MemUsage}}"` lines -> MiB of this project's containers. */
export function sumDockerStats(output: string, project = COMPOSE_PROJECT): number {
  return output
    .split(/\r?\n/)
    .map((line) => line.split(';'))
    .filter(([name]) => name?.startsWith(`${project}-`))
    .reduce((sum, [, usage]) => sum + parseDockerMem(usage ?? ''), 0);
}

/** `tasklist /FO CSV /NH` lines ("chrome.exe","1234","Console","1","123,456 K") -> [MiB, processes]. */
export function sumTasklist(output: string): [number, number] {
  let kib = 0;
  let count = 0;
  for (const line of output.split(/\r?\n/)) {
    const fields = line.match(/"([^"]*)"/g)?.map((f) => f.slice(1, -1));
    if (!fields || fields.length < 5 || !/chrome/i.test(fields[0]!)) continue;
    kib += Number(fields[4]!.replace(/[^\d]/g, '')) || 0;
    count += 1;
  }
  return [kib / 1024, count];
}

/** `ps -eo rss=,comm=` lines -> [MiB, processes] of chrome / chrome-headless-shell. */
export function sumPs(output: string): [number, number] {
  let kib = 0;
  let count = 0;
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!match || !/chrome/i.test(match[2]!)) continue;
    kib += Number(match[1]);
    count += 1;
  }
  return [kib / 1024, count];
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: 15_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (_e, stdout) => resolve(String(stdout ?? '')),
    );
  });
}

export async function sampleMemory(): Promise<MemorySample> {
  const [docker, chrome] = await Promise.all([
    run('docker', ['stats', '--no-stream', '--format', '{{.Name}};{{.MemUsage}}']),
    process.platform === 'win32'
      ? run('tasklist', ['/FI', 'IMAGENAME eq chrome.exe', '/FO', 'CSV', '/NH']).then(sumTasklist)
      : run('ps', ['-eo', 'rss=,comm=']).then(sumPs),
  ]);
  return {
    dockerMiB: sumDockerStats(docker),
    chromeMiB: chrome[0],
    chromeProcesses: chrome[1],
    systemUsedMiB: (os.totalmem() - os.freemem()) / (1024 * 1024),
  };
}

/** Keeps the highest value of each field. */
export function peaks(samples: readonly MemorySample[]): MemoryPeaks {
  const max = (pick: (s: MemorySample) => number) =>
    Math.round(samples.reduce((m, s) => Math.max(m, pick(s)), 0));
  return {
    samples: samples.length,
    dockerMiB: max((s) => s.dockerMiB),
    chromeMiB: max((s) => s.chromeMiB),
    chromeProcesses: max((s) => s.chromeProcesses),
    systemUsedMiB: max((s) => s.systemUsedMiB),
    systemTotalMiB: Math.round(os.totalmem() / (1024 * 1024)),
  };
}

/** Samples every `everyMs` until stopped; returns the peaks. */
export function startSampling(everyMs = 3_000): { stop(): Promise<MemoryPeaks> } {
  const samples: MemorySample[] = [];
  let pending: Promise<void> = Promise.resolve();
  const take = () => {
    pending = sampleMemory().then(
      (s) => void samples.push(s),
      () => undefined,
    );
  };
  take();
  const timer = setInterval(take, everyMs);
  return {
    async stop() {
      clearInterval(timer);
      await pending;
      return peaks(samples);
    },
  };
}
