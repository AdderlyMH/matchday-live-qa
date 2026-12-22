#!/usr/bin/env node
/** Wires the command line to the process: argv, the environment, the clock, the real GitHub client. */
import { resolve } from 'node:path';
import { runCommand } from './commands';
import { GitHubClient } from './github';

runCommand(process.argv.slice(2), {
  env: process.env,
  now: new Date(),
  out: (line) => console.log(line),
  repoRoot: resolve(__dirname, '..', '..'),
  makeApi: (token, repo, budget) =>
    new GitHubClient({ token, repo, budget, apiUrl: process.env.GITHUB_API_URL }),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
