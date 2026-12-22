#!/usr/bin/env node
/** Wires the command line to the process: argv, the environment, the clock, Claude Code and GitHub. */
import { resolve } from 'node:path';
import { GitHubClient } from '@matchday/metrics';
import { checkCli } from './check-cli';
import { ClaudeCli } from './claude-cli';
import { runCommand } from './commands';

runCommand(process.argv.slice(2), {
  env: process.env,
  now: new Date(),
  out: (line) => console.log(line),
  repoRoot: resolve(__dirname, '..', '..'),
  makeModel: (model) => new ClaudeCli({ model, env: process.env }),
  makeApi: (token, repo) =>
    new GitHubClient({ token, repo, budget: 60, apiUrl: process.env.GITHUB_API_URL }),
  checkCli: (model) => checkCli(model, process.env),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
