/**
 * `npm run chaos`: brings the chaos stack up, refuses to start if a toxic is
 * left from an earlier run, runs the experiments (all, or the ids given) one
 * or more times, as two Jest batches per iteration (protocol CH-0nn, browser
 * CH-1nn: the real tv-web, built first) with memory sampled during each, writes chaos/reports (JUnit, Jest JSON, the experiments'
 * numbers, summary.md and summary.json), dumps the compose logs and the proxy
 * state whenever something failed, and always tears the stack down (unless
 * --keep-stack). Exit code: 0 all passed, 1 an experiment failed, 2 usage,
 * 3 the stack or the proxies were not ready (environment or infra).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { compose, endpoints, EXPECTED_PROXIES, REPO_ROOT } from '../stack/stack';
import { ToxiproxyClient } from '../toxiproxy/client';
import { assertCleanProxies, ToxicGuardError } from '../toxiproxy/guard';
import { batchesFor, parseArgs, selectionArgs, USAGE, UsageError } from './args';
import type { Batch, RunOptions } from './args';
import { startSampling } from './memory';
import type { MemoryPeaks } from './memory';
import { readPrevious, renderMarkdown, summarise } from './summary';
import type { JestJson, MemoryReport, ResultFile } from './summary';

const CHAOS_DIR = path.join(REPO_ROOT, 'chaos');
const REPORTS_DIR = path.join(CHAOS_DIR, 'reports');

function log(line: string): void {
  process.stdout.write(`[chaos] ${line}\n`);
}

async function dumpEvidence(label: string, toxiproxy: ToxiproxyClient): Promise<void> {
  const logs = await compose(['logs', '--no-color', '--timestamps'], 120_000);
  writeFileSync(
    path.join(REPORTS_DIR, `compose-logs-${label}.txt`),
    `${logs.stdout}${logs.stderr}`,
  );
  let proxies: string;
  try {
    proxies = JSON.stringify(await toxiproxy.proxies(), null, 2);
  } catch (error) {
    proxies = JSON.stringify({ error: String(error) });
  }
  writeFileSync(path.join(REPORTS_DIR, `proxies-${label}.json`), `${proxies}\n`);
  const ps = await compose(['ps', '--all'], 60_000);
  writeFileSync(path.join(REPORTS_DIR, `compose-ps-${label}.txt`), `${ps.stdout}${ps.stderr}`);
  log(
    `evidence written: chaos/reports/compose-logs-${label}.txt, proxies-${label}.json, compose-ps-${label}.txt`,
  );
}

function jestFile(batch: Batch, iteration: number): string {
  return path.join(REPORTS_DIR, `jest-${batch.name}-${iteration}.json`);
}

function runJest(batch: Batch, iteration: number): Promise<number> {
  const jestBin = require.resolve('jest/bin/jest', { paths: [CHAOS_DIR] });
  const args = [
    // Puppeteer is ESM-only (browser batch); harmless for the protocol batch.
    '--experimental-vm-modules',
    jestBin,
    '--config',
    path.join(CHAOS_DIR, batch.config),
    '--runInBand',
    '--ci',
    '--json',
    '--outputFile',
    jestFile(batch, iteration),
    ...selectionArgs(batch.ids),
  ];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: CHAOS_DIR,
      stdio: 'inherit',
      env: { ...process.env, CHAOS_ITERATION: String(iteration), CHAOS_REPORTS_DIR: REPORTS_DIR },
    });
    child.on('close', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

/** Builds tv-web (vite preview serves tv-web/dist) before the browser batch. */
function buildTvWeb(): Promise<number> {
  return new Promise((resolve) => {
    // npm is a .cmd on Windows: one command string through the shell there (no
    // separate args with shell: true, which Node deprecates), plain spawn elsewhere.
    const child =
      process.platform === 'win32'
        ? spawn('npm run build --workspace @matchday/tv-web', {
            cwd: REPO_ROOT,
            stdio: 'inherit',
            shell: true,
          })
        : spawn('npm', ['run', 'build', '--workspace', '@matchday/tv-web'], {
            cwd: REPO_ROOT,
            stdio: 'inherit',
          });
    child.on('close', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

function readResults(): ResultFile[] {
  const dir = path.join(REPORTS_DIR, 'results');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as ResultFile);
}

async function run(options: RunOptions): Promise<number> {
  const stack = endpoints();
  const toxiproxy = new ToxiproxyClient(stack.toxiproxy);

  if (options.clear) {
    await toxiproxy.reset();
    log(`cleared: every toxic removed and every proxy enabled on ${stack.toxiproxy}`);
    return 0;
  }

  rmSync(REPORTS_DIR, { recursive: true, force: true });
  mkdirSync(REPORTS_DIR, { recursive: true });
  const started = new Date().toISOString();

  if (!options.keepStack) {
    log('starting the chaos stack (docker compose up --build --wait) …');
    const up = await compose(['up', '--build', '--wait'], 900_000);
    if (up.code !== 0) {
      process.stderr.write(`${up.stdout}${up.stderr}`);
      log('the stack did not come up: an environment or infra failure, not an experiment result.');
      await dumpEvidence('stack-up', toxiproxy);
      await compose(['down', '-v'], 300_000);
      return 3;
    }
  }

  let exit = 0;
  try {
    try {
      await assertCleanProxies(toxiproxy, EXPECTED_PROXIES);
    } catch (error) {
      if (!(error instanceof ToxicGuardError)) throw error;
      process.stderr.write(`${error.message}\n`);
      return 3;
    }
    const version = await toxiproxy.version();
    log(
      `Toxiproxy ${version} at ${stack.toxiproxy}; clean. Running ${options.ids.length ? options.ids.join(', ') : 'every experiment'} ×${options.repeat}.`,
    );

    const batches = batchesFor(options.ids);
    if (batches.some((b) => b.name === 'browser')) {
      log('building tv-web for the browser experiments …');
      if ((await buildTvWeb()) !== 0) {
        log('tv-web did not build: the browser experiments cannot run (test or environment).');
        return 3;
      }
    }
    const memory: MemoryReport = {};
    const runs: { iteration: number; json: JestJson }[] = [];
    for (let iteration = 1; iteration <= options.repeat; iteration += 1) {
      log(`iteration ${iteration}/${options.repeat}`);
      let code = 0;
      for (const batch of batches) {
        log(`${batch.name} experiments${batch.ids.length ? ` (${batch.ids.join(', ')})` : ''}`);
        const sampling = startSampling();
        const batchCode = await runJest(batch, iteration);
        const peak: MemoryPeaks = await sampling.stop();
        const held = memory[batch.name];
        memory[batch.name] = held
          ? {
              ...peak,
              dockerMiB: Math.max(held.dockerMiB, peak.dockerMiB),
              chromeMiB: Math.max(held.chromeMiB, peak.chromeMiB),
              chromeProcesses: Math.max(held.chromeProcesses, peak.chromeProcesses),
              systemUsedMiB: Math.max(held.systemUsedMiB, peak.systemUsedMiB),
              samples: held.samples + peak.samples,
            }
          : peak;
        if (batchCode !== 0) code = batchCode;
        const jsonFile = jestFile(batch, iteration);
        if (existsSync(jsonFile))
          runs.push({ iteration, json: JSON.parse(readFileSync(jsonFile, 'utf8')) as JestJson });
      }
      let leftovers = false;
      try {
        await assertCleanProxies(toxiproxy, EXPECTED_PROXIES);
      } catch (error) {
        leftovers = true;
        process.stderr.write(`${String(error instanceof Error ? error.message : error)}\n`);
      }
      if (code !== 0 || leftovers) {
        exit = 1;
        await dumpEvidence(`iteration-${iteration}`, toxiproxy);
        if (leftovers) await toxiproxy.reset(); // so the next iteration is not poisoned
      }
    }

    const summaries = summarise(runs, readResults());
    const previousFile = options.previous;
    const previous = previousFile
      ? readPrevious(process.env.CHAOS_PREVIOUS_LABEL || previousFile, () =>
          readFileSync(previousFile, 'utf8'),
        )
      : process.env.CHAOS_PREVIOUS_NOTE
        ? { label: '', summaries: null, note: process.env.CHAOS_PREVIOUS_NOTE }
        : undefined;
    writeFileSync(
      path.join(REPORTS_DIR, 'memory.json'),
      `${JSON.stringify(memory, null, 2)}
`,
    );
    const markdown = renderMarkdown(summaries, {
      started,
      repeat: options.repeat,
      toxiproxy: version,
      ...(previous ? { previous } : {}),
      memory,
    });
    writeFileSync(path.join(REPORTS_DIR, 'summary.md'), markdown);
    writeFileSync(
      path.join(REPORTS_DIR, 'summary.json'),
      `${JSON.stringify(summaries, null, 2)}\n`,
    );
    if (process.env.GITHUB_STEP_SUMMARY)
      writeFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, { flag: 'a' });
    process.stdout.write(`\n${markdown}`);
    if (summaries.some((s) => s.verdict !== 'pass')) exit = 1;
    return exit;
  } finally {
    if (!options.keepStack) {
      log('tearing the chaos stack down (docker compose down -v) …');
      await compose(['down', '-v'], 300_000);
    }
  }
}

async function main(): Promise<void> {
  let options: RunOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n\n${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  process.exitCode = await run(options);
}

void main();
