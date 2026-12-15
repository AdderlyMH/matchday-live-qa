#!/usr/bin/env node
/** Entry point: `npm run net-switch -- [options]` (see tools/net-switch/README.md). */
import { runCli } from './cli';

void runCli(process.argv.slice(2), {
  log: (line) => console.log(line),
  error: (line) => console.error(line),
  onStop: (handler) => {
    process.once('SIGINT', handler);
    process.once('SIGTERM', handler);
  },
}).then((code) => {
  process.exitCode = code;
});
