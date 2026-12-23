#!/usr/bin/env node
/** Wires the bug-to-tests commands to the process: argv, the clock, Claude Code and Docker. */
import { join, resolve } from 'node:path';
import { checkCli } from '../check-cli';
import { ClaudeCli, runProcess } from '../claude-cli';
import { BUG_ANSWER_JSON_SCHEMA } from './answer';
import { runBugCommand } from './commands';
import { DockerSandbox } from './sandbox';

/** Up to three test files take longer to write than a label. */
const CALL_TIMEOUT_MS = 10 * 60_000;
const repoRoot = resolve(__dirname, '..', '..', '..');
const STUB_REPLY = JSON.stringify({ tests: [{ reason: 'stub', code: 'stub' }], untested: [] });

runBugCommand(process.argv.slice(2), {
  now: new Date(),
  out: (line) => console.log(line),
  repoRoot,
  reportsDir: join(repoRoot, 'reports', 'bug-tests'),
  makeModel: (model) =>
    new ClaudeCli({
      model,
      env: process.env,
      schema: BUG_ANSWER_JSON_SCHEMA,
      timeoutMs: CALL_TIMEOUT_MS,
    }),
  sandbox: new DockerSandbox({ repoRoot }),
  checkCli: (model) =>
    checkCli(model, process.env, (call) => runProcess('claude', call), {
      schema: BUG_ANSWER_JSON_SCHEMA,
      reply: STUB_REPLY,
    }),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
