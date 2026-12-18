/**
 * `npm run chaos`: brings the chaos stack up, refuses to start if a toxic is
 * left from an earlier run, runs the experiments (all, or the ids given) one
 * or more times, writes chaos/reports (JUnit, Jest JSON, the experiments'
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
import { parseArgs, selectionArgs, USAGE, UsageError } from './args';
import type { RunOptions } from './args';
import { renderMarkdown, summarise } from './summary';
import type { JestJson, ResultFile } from './summary';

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

function runJest(iteration: number, options: RunOptions): Promise<number> {
  const jestBin = require.resolve('jest/bin/jest', { paths: [CHAOS_DIR] });
  const args = [
    jestBin,
    '--config',
    path.join(CHAOS_DIR, 'jest.experiments.config.js'),
    '--runInBand',
    '--ci',
    '--json',
    '--outputFile',
    path.join(REPORTS_DIR, `jest-${iteration}.json`),
    ...selectionArgs(options.ids),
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

    const runs: { iteration: number; json: JestJson }[] = [];
    for (let iteration = 1; iteration <= options.repeat; iteration += 1) {
      log(`iteration ${iteration}/${options.repeat}`);
      const code = await runJest(iteration, options);
      const jsonFile = path.join(REPORTS_DIR, `jest-${iteration}.json`);
      if (existsSync(jsonFile))
        runs.push({ iteration, json: JSON.parse(readFileSync(jsonFile, 'utf8')) as JestJson });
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
    const markdown = renderMarkdown(summaries, {
      started,
      repeat: options.repeat,
      toxiproxy: version,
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
