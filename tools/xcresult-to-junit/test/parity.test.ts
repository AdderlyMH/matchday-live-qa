/**
 * Phase 7B (R-07, docs/adr/0015): the iOS UI tests attach their parity
 * traces to the result bundle; `xcresult-to-junit parity` exports the
 * attachments (`xcrun xcresulttool export attachments`) and writes each trace
 * to reports/parity/ios/<scenario>[-<variant>].<v1|v2>.json for the comparer.
 * Traces are recognised by their content, not by the exported file names.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli';
import type { Exec } from '../src/cli';
import { collectParityTraces } from '../src/parity';

const trace = (scenario: string, variant: string | null, overlay: string) =>
  JSON.stringify({ format: 1, platform: 'ios', scenario, variant, overlay, test: 't', steps: [] });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'parity-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function exported(files: Record<string, string>): string {
  const exportDir = path.join(dir, 'export');
  mkdirSync(exportDir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(exportDir, name), text);
  return exportDir;
}

describe('collectParityTraces', () => {
  test('R-07: writes each iOS trace under its parity name and ignores every other attachment', () => {
    const exportDir = exported({
      'manifest.json': '[{"attachments":[]}]',
      'A1B2.json': trace('VOTE-003', 'a', 'v2'),
      C3D4: trace('PARITY-001', null, 'v1'), // no extension: recognised by content
      'E5F6.json': JSON.stringify({
        format: 1,
        platform: 'android',
        scenario: 'X',
        variant: null,
        overlay: 'v1',
      }),
      'hooks.txt': 'testhook-focus: feed-list',
      'G7H8.json': '{not json',
      'screenshot.png': 'png',
    });
    const out = path.join(dir, 'out');
    expect(collectParityTraces(exportDir, out)).toEqual([
      'PARITY-001.v1.json',
      'VOTE-003-a.v2.json',
    ]);
    expect(readdirSync(out).sort()).toEqual(['PARITY-001.v1.json', 'VOTE-003-a.v2.json']);
    expect(JSON.parse(readFileSync(path.join(out, 'VOTE-003-a.v2.json'), 'utf8'))).toMatchObject({
      scenario: 'VOTE-003',
      overlay: 'v2',
    });
  });

  test('two traces for the same run are an error, never one silently replacing the other', () => {
    const exportDir = exported({
      'a.json': trace('VOTE-005', null, 'v1'),
      'b.json': trace('VOTE-005', null, 'v1'),
    });
    expect(() => collectParityTraces(exportDir, path.join(dir, 'out'))).toThrow(
      'two parity traces for VOTE-005.v1.json',
    );
  });
});

describe('xcresult-to-junit parity', () => {
  const io = () => {
    const lines: string[] = [];
    return {
      lines,
      io: { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) },
    };
  };

  test('exports the attachments with xcresulttool, then writes the traces', async () => {
    const calls: string[][] = [];
    const exec: Exec = (command, args) => {
      calls.push([command, ...args]);
      const out = args[args.indexOf('--output-path') + 1]!;
      mkdirSync(out, { recursive: true });
      writeFileSync(path.join(out, 'X.json'), trace('FOCUS-001', null, 'v2'));
      return Promise.resolve('');
    };
    const { lines, io: cliIo } = io();
    const out = path.join(dir, 'parity', 'ios');
    const code = await runCli(
      ['parity', 'Run.xcresult', out, '--export-dir', path.join(dir, 'att')],
      cliIo,
      exec,
    );
    expect(code).toBe(0);
    expect(calls).toEqual([
      [
        'xcrun',
        'xcresulttool',
        'export',
        'attachments',
        '--path',
        'Run.xcresult',
        '--output-path',
        path.join(dir, 'att'),
      ],
    ]);
    expect(existsSync(path.join(out, 'FOCUS-001.v2.json'))).toBe(true);
    expect(lines.join('\n')).toContain('1 parity trace');
  });

  test('a folder of exported attachments is read without xcresulttool (any OS)', async () => {
    const exportDir = exported({ 'a.json': trace('FLAG-001', null, 'v1') });
    const { io: cliIo } = io();
    const exec: Exec = () => Promise.reject(new Error('not called'));
    expect(await runCli(['parity', exportDir, path.join(dir, 'o')], cliIo, exec)).toBe(0);
    expect(readdirSync(path.join(dir, 'o'))).toEqual(['FLAG-001.v1.json']);
  });

  test('no trace in the bundle is a failure: the comparer would have nothing to compare', async () => {
    const exportDir = exported({ 'manifest.json': '[]' });
    const { lines, io: cliIo } = io();
    expect(await runCli(['parity', exportDir, path.join(dir, 'o')], cliIo)).toBe(1);
    expect(lines.join('\n')).toContain('no parity trace');
  });
});
