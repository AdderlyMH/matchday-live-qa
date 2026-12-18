import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { main, USAGE } from '../../src/cli';
import type { Trace } from '../../src/trace';
import { traceFileName } from '../../src/trace';
import { ALLOWED, v1Trace, v2Trace, v2With } from '../helpers/traces';

let root: string;
let out: string[];
let err: string[];
let summary: string;

function io(env: Record<string, string | undefined> = {}) {
  return {
    cwd: root,
    env,
    stdout: (t: string) => out.push(t),
    stderr: (t: string) => err.push(t),
  };
}

function writeTraces(...traces: Trace[]) {
  const dir = path.join(root, 'reports', 'parity', 'tv-web');
  mkdirSync(dir, { recursive: true });
  for (const t of traces) writeFileSync(path.join(dir, traceFileName(t)), JSON.stringify(t));
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'parity-'));
  out = [];
  err = [];
  summary = path.join(root, 'summary.md');
  mkdirSync(path.join(root, 'test-plan', 'parity'), { recursive: true });
  writeFileSync(
    path.join(root, 'test-plan', 'parity', 'allowed-differences.yaml'),
    stringify({ differences: ALLOWED }),
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test('R-07: parity holds: exit 0, one line per scenario, summary written and appended to the job summary', () => {
  writeTraces(v1Trace(), v2Trace());
  expect(main([], io({ GITHUB_STEP_SUMMARY: summary }))).toBe(0);
  expect(out.join('')).toContain('parity       VOTE-003-a     3 steps, allowed: AD-001, AD-002');
  expect(out.join('')).toContain('parity holds');
  const md = readFileSync(path.join(root, 'reports', 'parity', 'tv-web-summary.md'), 'utf8');
  expect(md).toContain('| VOTE-003-a | 3 | parity | AD-001, AD-002 |');
  expect(readFileSync(summary, 'utf8')).toBe(md);
  const json = JSON.parse(
    readFileSync(path.join(root, 'reports', 'parity', 'tv-web-result.json'), 'utf8'),
  ) as { ok: boolean };
  expect(json.ok).toBe(true);
});

test('a difference: exit 1, and the scenario, step and field are named', () => {
  writeTraces(
    v1Trace(),
    v2With((t) => {
      t.steps[0]!.elements['player-state']!.text = 'playing';
    }),
  );
  expect(main([], io())).toBe(1);
  expect(out.join('')).toContain(
    'VOTE-003-a step 0 (launch): elements["player-state"].text: v1 "ad" | v2 "playing"',
  );
  expect(out.join('')).toContain('parity FAILED');
  const md = readFileSync(path.join(root, 'reports', 'parity', 'tv-web-summary.md'), 'utf8');
  expect(md).toContain('**1 unexplained difference(s)**');
  expect(md).toContain('### Problems');
});

test('a stale allowed difference fails a full run; --partial does not judge it', () => {
  const t = v1Trace();
  const v2 = v2Trace();
  for (const s of [...t.steps, ...v2.steps]) delete s.elements['poll-panel'];
  writeTraces(t, v2);
  expect(main([], io())).toBe(1);
  expect(out.join('')).toContain('STALE        AD-002 (elements.path) lists poll-panel');
  out = [];
  expect(main(['--partial'], io())).toBe(0);
});

test('a scenario with only one trace is not compared, and fails', () => {
  writeTraces(v1Trace());
  expect(main(['--partial'], io())).toBe(1);
  expect(out.join('')).toContain('no v2 trace for VOTE-003-a');
});

test('files that are not traces are ignored', () => {
  writeTraces(v1Trace(), v2Trace());
  writeFileSync(path.join(root, 'reports', 'parity', 'tv-web', 'notes.txt'), 'x');
  expect(main([], io())).toBe(0);
});

test.each([
  [['--bogus'], 'unknown argument --bogus'],
  [['--traces'], '--traces needs a value'],
])('bad arguments %j: exit 2', (argv, message) => {
  expect(main(argv, io())).toBe(2);
  expect(err.join('')).toContain(message);
});

test('--help prints the usage', () => {
  expect(main(['--help'], io())).toBe(0);
  expect(out.join('')).toBe(USAGE);
});

test('no trace folder, an empty one, or a broken trace: exit 2 with the reason', () => {
  expect(main([], io())).toBe(2);
  expect(err.join('')).toMatch(/no trace folder .* run npm run e2e first/);
  mkdirSync(path.join(root, 'reports', 'parity', 'tv-web'), { recursive: true });
  err = [];
  expect(main([], io())).toBe(2);
  expect(err.join('')).toMatch(/nothing to compare/);
  writeFileSync(path.join(root, 'reports', 'parity', 'tv-web', 'X.v1.json'), '{');
  err = [];
  expect(main([], io())).toBe(2);
  expect(err.join('')).toMatch(/X\.v1\.json: not JSON/);
});

test('--traces, --allowed, --out and --platform', () => {
  const dir = path.join(root, 'elsewhere');
  mkdirSync(dir);
  const a = { ...v1Trace(), platform: 'android' };
  const b = { ...v2Trace(), platform: 'android' };
  writeFileSync(path.join(dir, traceFileName(a)), JSON.stringify(a));
  writeFileSync(path.join(dir, traceFileName(b)), JSON.stringify(b));
  const allowed = path.join(root, 'a.yaml');
  writeFileSync(
    allowed,
    stringify({ differences: ALLOWED.map((d) => ({ ...d, platform: 'android' })) }),
  );
  const code = main(
    ['--platform', 'android', '--traces', dir, '--allowed', allowed, '--out', 'o'],
    io(),
  );
  expect(code).toBe(0);
  expect(readFileSync(path.join(root, 'o', 'android-summary.md'), 'utf8')).toContain('android');
});
