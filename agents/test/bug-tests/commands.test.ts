/** The commands, with a fake model and a fake sandbox: no call, no Docker. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MAX_FULL_EVALS } from '../../src/bug-tests/bar';
import { applyPatch, loadBugs } from '../../src/bug-tests/bugs';
import { runBugCommand } from '../../src/bug-tests/commands';
import type { BugDeps } from '../../src/bug-tests/commands';
import { ModelError } from '../../src/model';
import { FakeModel } from '../support/build';
import { bugAnswer, FakeSandbox, GOOD_TEST } from '../support/bug-tests';

const ROOT = resolve(__dirname, '..', '..', '..');
const bugs = loadBugs(ROOT);
const texts = (patch: string) => Object.values(applyPatch(ROOT, patch)).join('\n');
const bugTexts = new Set(bugs.map((b) => texts(b.patch)));
/** Each hand-written test fails on its own bug. */
const suite = (changed: string | null) => {
  const bug = bugs.find((b) => texts(b.patch) === changed);
  return bug ? bug.hand_written.map((h) => `${h.file}|${h.title} and more`) : [];
};

let out: string;
let lines: string[];
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'bug-tests-cmd-'));
  lines = [];
});
afterEach(() => rmSync(out, { recursive: true }));

const setup = (
  answer: (call: number) => string | Error = () => bugAnswer([GOOD_TEST]),
  sandbox = new FakeSandbox((_, c) => (c && bugTexts.has(c) ? 'assert' : 'pass'), undefined, suite),
) => {
  const model = new FakeModel((_prompt, call) => answer(call));
  const deps: BugDeps = {
    now: new Date('2026-12-23T10:00:00Z'),
    out: (line) => lines.push(line),
    repoRoot: ROOT,
    reportsDir: out,
    makeModel: () => model,
    sandbox,
    checkCli: () => Promise.resolve([{ name: 'x', ok: true, detail: '' }]),
  };
  return { deps, model, sandbox };
};
const evalDir = () =>
  join(
    out,
    readdirSync(out).find((d) => d.startsWith('eval-'))!,
  );

test('eval without --run makes no call and starts no container', async () => {
  const { deps, model, sandbox } = setup();
  expect(await runBugCommand(['eval'], deps)).toBe(0);
  expect(model.prompts).toHaveLength(0);
  expect(sandbox.prepared).toBe(0);
  expect(lines.join('\n')).toMatch(/DRY RUN.*8 calls/s);
});

test('eval --run: 8 calls, the bar, the tests and the raw answers in reports, and nothing in the suites', async () => {
  const { deps, model } = setup();
  const before = readdirSync(join(ROOT, 'tv-web', 'test')).sort();
  expect(await runBugCommand(['eval', '--run'], deps)).toBe(0);
  expect(model.prompts).toHaveLength(8);
  const dir = evalDir();
  expect(readdirSync(dir).sort()).toEqual(['answers.json', 'report.json', 'report.md', 'tests']);
  expect(readdirSync(join(dir, 'tests'))).toHaveLength(8);
  expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/Verdict: \*\*passed\*\*/);
  expect(readdirSync(join(ROOT, 'tv-web', 'test')).sort()).toEqual(before);
});

test('no call is made when the eval set itself does not hold: a hand-written test that misses its bug', async () => {
  const { deps, model } = setup(undefined, new FakeSandbox(() => 'pass'));
  expect(await runBugCommand(['eval', '--run'], deps)).toBe(1);
  expect(model.prompts).toHaveLength(0);
  expect(lines.join('\n')).toMatch(/spoken-name: .*hand-written/);
});

test('a failed call stops the eval, and the answers so far are kept', async () => {
  const { deps, model } = setup((call) =>
    call >= 3 ? new ModelError('limit', 'usage limit') : bugAnswer([GOOD_TEST]),
  );
  expect(await runBugCommand(['eval', '--run'], deps)).toBe(1);
  expect(model.prompts.length).toBeLessThan(8);
  const answers = JSON.parse(readFileSync(join(evalDir(), 'answers.json'), 'utf8')) as {
    complete: boolean;
    answers: unknown[];
  };
  expect(answers.complete).toBe(false);
  expect(answers.answers.length).toBeGreaterThanOrEqual(2);
  expect(lines.join('\n')).toMatch(/usage limit/);
});

test(`no more than ${MAX_FULL_EVALS} full evals`, async () => {
  for (let i = 0; i < MAX_FULL_EVALS; i++) {
    mkdirSync(join(out, `eval-${i}`));
    writeFileSync(join(out, `eval-${i}`, 'answers.json'), JSON.stringify({ complete: true }));
  }
  const { deps, model } = setup();
  expect(await runBugCommand(['eval', '--run'], deps)).toBe(1);
  expect(model.prompts).toHaveLength(0);
  expect(lines.join('\n')).toMatch(/2 full evals/);
});

test('judge reads kept answers again, without a call', async () => {
  const first = setup();
  await runBugCommand(['eval', '--run'], first.deps);
  const { deps, model } = setup();
  const file = join(evalDir(), 'answers.json');
  expect(await runBugCommand(['judge', '--answers', file], deps)).toBe(0);
  expect(model.prompts).toHaveLength(0);
});

describe('generate: one new bug report', () => {
  const args = () => {
    const report = join(out, 'member.md');
    writeFileSync(report, 'The line under the video is wrong during the ads.');
    return ['generate', '--report', report, '--files', 'tv-web/src/components/overlay/v2/copy.ts'];
  };
  test('without --run: no call', async () => {
    const { deps, model } = setup();
    expect(await runBugCommand(args(), deps)).toBe(0);
    expect(model.prompts).toHaveLength(0);
  });
  test('with a patch that brings the bug back: judged like in the eval', async () => {
    const { deps, model } = setup();
    const patch = 'agents/bug-tests/patches/ad-state-playing.patch';
    expect(await runBugCommand([...args(), '--patch', patch, '--run'], deps)).toBe(0);
    expect(model.prompts).toHaveLength(1);
    expect(model.prompts[0]!.user).toContain('The line under the video is wrong');
    const dir = join(
      out,
      readdirSync(out).find((d) => d.startsWith('generate-'))!,
    );
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/valid/);
  });
  test('without a patch the report says that nothing proves the tests catch it', async () => {
    const { deps } = setup();
    await runBugCommand([...args(), '--run'], deps);
    const dir = join(
      out,
      readdirSync(out).find((d) => d.startsWith('generate-'))!,
    );
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/not run on the bug/);
  });
  test('only source files of tv-web are given to the model', async () => {
    const { deps } = setup();
    const bad = args().with(-1, 'tv-web/test/component/app.test.tsx');
    await expect(runBugCommand([...bad, '--run'], deps)).rejects.toThrow(/tv-web\/src/);
  });
});
