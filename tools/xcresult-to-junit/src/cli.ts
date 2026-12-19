/**
 * The command line, as a function the tests drive.
 *
 *   convert <tests.json> <out.xml> [--summary <summary.json>] [--strict]
 *       Any OS: a saved `get test-results tests` JSON to one JUnit file.
 *   bundle <bundle.xcresult> <out dir> [--raw-dir <dir>] [--strict]
 *       macOS only: runs `xcrun xcresulttool get test-results tests` and
 *       `... summary`, saves both raw JSON files FIRST (so CI can upload them
 *       even when the conversion fails), then writes <out dir>/MatchdayLiveUITests.xml.
 *   parity <bundle.xcresult | exported folder> <out dir> [--export-dir <dir>]
 *       Phase 7B: the parity traces the UI tests attached. With a bundle (macOS),
 *       runs `xcrun xcresulttool export attachments` into --export-dir (default
 *       <out dir>/../ios-attachments); with a folder (any OS), reads it. Writes
 *       each trace to <out dir>/<scenario>[-<variant>].<v1|v2>.json (src/parity.ts).
 *
 * Exit codes: 0 converted, 1 a conversion or tool failure, 2 bad usage.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkSummary, ConversionError, convertTests } from './convert';
import type { JunitCase } from './convert';
import { renderJunit } from './junit';
import { collectParityTraces } from './parity';

export interface CliIo {
  log(line: string): void;
  error(line: string): void;
}

/** Runs a command and resolves with its stdout (rejects if it fails). */
export type Exec = (command: string, args: string[]) => Promise<string>;

export const USAGE = `usage:
  xcresult-to-junit convert <tests.json> <out.xml> [--summary <summary.json>] [--strict]
  xcresult-to-junit bundle <bundle.xcresult> <out dir> [--raw-dir <dir>] [--strict]
  xcresult-to-junit parity <bundle.xcresult | exported folder> <out dir> [--export-dir <dir>]`;

export const REPORT_NAME = 'MatchdayLiveUITests';

const realExec: Exec = (command, args) =>
  new Promise((resolve, reject) => {
    // The JSON of a full UI run is a few MB: room for 256 MB.
    execFile(command, args, { maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}${stderr ? `\n${stderr}` : ''}`));
      else resolve(stdout);
    });
  });

interface Parsed {
  mode: 'convert' | 'bundle' | 'parity';
  exportDir?: string;
  input: string;
  output: string;
  summary?: string;
  rawDir?: string;
  strict: boolean;
}

function parse(argv: readonly string[]): Parsed | string {
  const [mode, ...rest] = argv;
  if (mode !== 'convert' && mode !== 'bundle' && mode !== 'parity')
    return `unknown command ${JSON.stringify(mode ?? '')}`;
  const positional: string[] = [];
  const parsed: Parsed = { mode, input: '', output: '', strict: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string;
    if (arg === '--strict') parsed.strict = true;
    else if (
      (arg === '--summary' && mode === 'convert') ||
      (arg === '--raw-dir' && mode === 'bundle') ||
      (arg === '--export-dir' && mode === 'parity')
    ) {
      const value = rest[++i];
      if (value === undefined) return `${arg} needs a value`;
      if (arg === '--summary') parsed.summary = value;
      else if (arg === '--export-dir') parsed.exportDir = value;
      else parsed.rawDir = value;
    } else if (arg.startsWith('--')) return `unknown option ${arg}`;
    else positional.push(arg);
  }
  if (positional.length !== 2) return `${mode} takes two paths`;
  [parsed.input, parsed.output] = positional as [string, string];
  return parsed;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw new ConversionError(
      `xcresult-to-junit: cannot read ${file}: ${(error as Error).message}`,
    );
  }
}

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function convert(tests: unknown, summary: unknown, out: string, strict: boolean, io: CliIo): void {
  const cases: JunitCase[] = convertTests(tests, { strict });
  if (summary !== undefined) checkSummary(cases, summary);
  write(out, renderJunit(cases, REPORT_NAME));
  const n = (o: JunitCase['outcome']) => cases.filter((c) => c.outcome === o).length;
  io.log(
    `xcresult-to-junit: ${cases.length} tests (${n('passed')} passed, ${n('failed')} failed, ${n('skipped')} skipped) -> ${out}`,
  );
}

export async function runCli(
  argv: readonly string[],
  io: CliIo,
  exec: Exec = realExec,
): Promise<number> {
  const parsed = parse(argv);
  if (typeof parsed === 'string') {
    io.error(`xcresult-to-junit: ${parsed}`);
    io.error(USAGE);
    return 2;
  }
  try {
    if (parsed.mode === 'convert') {
      const summary = parsed.summary === undefined ? undefined : readJson(parsed.summary);
      convert(readJson(parsed.input), summary, parsed.output, parsed.strict, io);
      return 0;
    }
    if (parsed.mode === 'parity') {
      let folder = parsed.input;
      if (parsed.input.endsWith('.xcresult')) {
        folder = parsed.exportDir ?? path.join(path.dirname(parsed.output), 'ios-attachments');
        try {
          await exec('xcrun', [
            'xcresulttool',
            'export',
            'attachments',
            '--path',
            parsed.input,
            '--output-path',
            folder,
          ]);
        } catch (error) {
          throw new ConversionError(
            `xcresult-to-junit: xcrun xcresulttool export attachments failed (macOS only): ${(error as Error).message}`,
          );
        }
      }
      const traces = collectParityTraces(folder, parsed.output);
      if (traces.length === 0) {
        throw new ConversionError(
          `xcresult-to-junit: no parity trace in ${folder}: did the UI tests attach them (ParityTracer)?`,
        );
      }
      io.log(
        `xcresult-to-junit: ${traces.length} parity trace(s) -> ${parsed.output}: ${traces.join(', ')}`,
      );
      return 0;
    }
    const rawDir = parsed.rawDir ?? parsed.output;
    const raw: Record<'tests' | 'summary', string> = { tests: '', summary: '' };
    for (const kind of ['tests', 'summary'] as const) {
      try {
        raw[kind] = await exec('xcrun', [
          'xcresulttool',
          'get',
          'test-results',
          kind,
          '--path',
          parsed.input,
        ]);
      } catch (error) {
        throw new ConversionError(
          `xcresult-to-junit: xcrun xcresulttool failed (it runs on macOS only): ${(error as Error).message}`,
        );
      }
      write(path.join(rawDir, `${kind}.json`), raw[kind]);
    }
    try {
      convert(
        JSON.parse(raw.tests) as unknown,
        JSON.parse(raw.summary) as unknown,
        path.join(parsed.output, `${REPORT_NAME}.xml`),
        parsed.strict,
        io,
      );
    } catch (error) {
      io.error(`xcresult-to-junit: the raw JSON is in ${rawDir} (tests.json, summary.json)`);
      throw error;
    }
    return 0;
  } catch (error) {
    if (!(error instanceof ConversionError) && !(error instanceof SyntaxError)) throw error;
    io.error(error.message);
    return 1;
  }
}
