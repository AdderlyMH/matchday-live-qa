#!/usr/bin/env node
/** Entry point: `npm run ios:junit -- <bundle> <out dir>` or `node dist/main.js convert ...` (see README.md). */
import { runCli } from './cli';

void runCli(process.argv.slice(2), {
  log: (line) => console.log(line),
  error: (line) => console.error(line),
}).then((code) => {
  process.exitCode = code;
});
