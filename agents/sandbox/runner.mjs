/**
 * Runs inside the sandbox container (docs/adr/0019). One job on stdin, one
 * line on stdout: the job's nonce, then JSON. Generated code never sees the
 * nonce, so nothing it prints can pass for a result.
 *
 *   { nonce, files: { 'tv-web/…': text }, action: 'static' | 'jest', tests: [...], timeoutMs }
 *
 * static: ESLint and tsc over the test files; nothing is executed.
 * jest:   the given test files or folders, in one Jest process.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = '/repo';
const APP = path.join(ROOT, 'tv-web');
const job = JSON.parse(readFileSync(0, 'utf8'));

for (const [file, text] of Object.entries(job.files)) {
  const target = path.resolve(ROOT, file);
  if (!/^\/repo\/tv-web\/(src|test\/generated)\//.test(target))
    throw new Error(`the runner does not write ${file}`);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

/** Node on one of the repo's own tools, with nothing but a PATH in its environment. */
function tool(cwd, script, args) {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', script), ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: '/tmp', CI: 'true' },
    encoding: 'utf8',
    timeout: job.timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    code: result.status,
    timedOut: result.error?.code === 'ETIMEDOUT',
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

let answer;
if (job.action === 'static') {
  const files = job.tests.map((t) => `tv-web/${t}`);
  // --no-inline-config: a comment in a generated file cannot switch a rule off.
  const lint = tool(ROOT, 'eslint/bin/eslint.js', [
    '--no-inline-config',
    '--format',
    'json',
    ...files,
  ]);
  const types = tool(APP, 'typescript/bin/tsc', [
    '-p',
    'tsconfig.generated.json',
    '--pretty',
    'false',
  ]);
  answer = {
    eslint: json(lint.stdout),
    tsc: types.stdout,
    tscCode: types.code,
    stderr: `${lint.stderr}${types.stderr}`.slice(-2000),
  };
} else {
  const out = '/tmp/jest-result.json';
  const run = tool(APP, 'jest/bin/jest.js', [
    '-c',
    'jest.config.cjs',
    '--ci',
    '--silent',
    '--reporters=default',
    '--maxWorkers=2',
    '--cacheDirectory=/tmp/jest',
    '--json',
    `--outputFile=${out}`,
    '--runTestsByPath',
    ...job.tests,
  ]);
  let jest = null;
  try {
    jest = json(readFileSync(out, 'utf8'));
  } catch {
    // No report: Jest was killed or could not start. The caller sees jest: null.
  }
  answer = { jest, timedOut: run.timedOut, stderr: run.stderr.slice(-2000) };
}
process.stdout.write(`\n${job.nonce}${JSON.stringify(answer)}\n`);
