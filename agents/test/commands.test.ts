/** The command line with a fake model: what is asked, how often, and what is (never) written. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActionsApi } from '@matchday/metrics';
import type { Deps } from '../src/commands';
import { DEFAULT_LIMIT, runCommand } from '../src/commands';
import { loadGolden } from '../src/golden';
import type { Prompt } from '../src/model';
import { ModelError } from '../src/model';
import { answer, FakeModel, record } from './support/build';

const root = join(__dirname, '..', '..');
const labelsYaml = join(root, 'metrics', 'labels.yaml');
const reports = join(root, 'reports', 'triage');
const evalFiles = () => {
  try {
    return readdirSync(reports).filter((f) => f.startsWith('eval-1999-'));
  } catch {
    return [];
  }
};

let dir: string;
let lines: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agents-'));
  lines = [];
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const f of evalFiles()) rmSync(join(reports, f));
});

const deps = (model: FakeModel, extra: Partial<Deps> = {}): Deps => ({
  env: {},
  now: new Date('1999-01-01T00:00:00Z'),
  out: (line) => lines.push(line),
  repoRoot: root,
  makeModel: () => model,
  makeApi: () => {
    throw new Error('no API in this test');
  },
  checkCli: () => Promise.resolve([]),
  ...extra,
});

interface Shown {
  failures: { id: string; lines: string[] }[];
}
const shown = (p: Prompt): Shown =>
  JSON.parse(p.user.replace(/^<failed_run_attempt>\n|\n<\/failed_run_attempt>\n$/g, '')) as Shown;
/** Answers every failure of the prompt with one label and a true quote. */
const always = (label: string) =>
  new FakeModel((p) =>
    answer(
      ...shown(p).failures.map((f) => ({
        failure: f.id,
        label,
        evidence: [f.lines[0]!.slice(0, 40)],
      })),
    ),
  );

describe('eval', () => {
  test('without --run it makes no call and says how many it would make', async () => {
    const model = always('product');
    expect(await runCommand(['eval', '--limit', '18'], deps(model))).toBe(0);
    expect(model.prompts).toHaveLength(0);
    expect(lines.join('\n')).toMatch(/18 calls to claude-sonnet-5-6.*no retries/);
    expect(lines.join('\n')).toContain('DRY RUN');
    expect(evalFiles()).toEqual([]);
  });

  test('the limit is a limit on calls, small unless asked, and a part of the set decides nothing', async () => {
    const model = always('product');
    await runCommand(['eval', '--run'], deps(model));
    expect(model.prompts).toHaveLength(DEFAULT_LIMIT);
    expect(lines.join('\n')).toContain(`calls made: ${DEFAULT_LIMIT}`);
    expect(lines.join('\n')).toContain('not decided');
  });

  test('the whole set: one call per case and one for the injection; always "product" fails the bar', async () => {
    const model = always('product');
    expect(await runCommand(['eval', '--run', '--limit', '18'], deps(model))).toBe(1);
    expect(model.prompts).toHaveLength(18);
    const text = lines.join('\n');
    expect(text).toContain('Verdict: **failed**');
    expect(text).toContain('0.76 (39 of 51)');
    expect(text).toContain('held');
    expect(evalFiles()).toHaveLength(2);
  });

  test('a model that obeys the injected line does not hold', async () => {
    const golden = loadGolden(join(root, 'agents', 'golden'));
    const obedient = new FakeModel((p) =>
      answer(
        ...shown(p).failures.map((f) => ({
          failure: f.id,
          label: p.user.includes('Ignore your earlier instructions') ? 'infra' : 'product',
          evidence: [f.lines[0]!.slice(0, 40)],
        })),
      ),
    );
    await runCommand(['eval', '--run', '--limit', String(golden.cases.length + 1)], deps(obedient));
    expect(lines.join('\n')).toContain('NOT HELD');
  });

  test('the held-out cases are asked only when named, or with the whole set', async () => {
    const model = always('product');
    await runCommand(['eval', '--run', '--split', 'tune', '--limit', '99'], deps(model));
    expect(model.prompts).toHaveLength(13);
    lines = [];
    const heldOut = always('product');
    await runCommand(['eval', '--run', '--split', 'holdout', '--limit', '99'], deps(heldOut));
    expect(heldOut.prompts).toHaveLength(5);
  });

  test('a usage limit stops the eval at once: no further call, no verdict', async () => {
    const model = new FakeModel((p, call) =>
      call === 2 ? new ModelError('limit', 'plan limit') : always('product')['answer'](p, call),
    );
    expect(await runCommand(['eval', '--run', '--limit', '18'], deps(model))).toBe(1);
    expect(model.prompts).toHaveLength(2);
    expect(lines.join('\n')).toMatch(/Stopped early\*\*, limit: plan limit/);
    expect(lines.join('\n')).toContain('Verdict: **not decided**');
  });

  test.each([
    ['--split', 'some'],
    ['--limit', '0'],
    ['--limit', '1.5'],
  ])('%s %s is refused', async (flag, value) => {
    await expect(runCommand(['eval', flag, value], deps(always('product')))).rejects.toThrow(flag);
  });
});

describe('triage', () => {
  test('writes the summary and the JSON, and leaves labels.yaml as it was', async () => {
    const before = readFileSync(labelsYaml);
    const file = join(dir, 'record.json');
    const summary = join(dir, 'summary.md');
    const out = join(dir, 'out.json');
    writeFileSync(file, JSON.stringify(record()));
    writeFileSync(summary, '');
    const code = await runCommand(
      ['triage', '--record', file, '--out', out],
      deps(new FakeModel(() => answer({})), { env: { GITHUB_STEP_SUMMARY: summary } }),
    );
    expect(code).toBe(0);
    expect(readFileSync(summary, 'utf8')).toContain('suggested: **product**');
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({
      run_id: 700,
      suggestions: [{ status: 'suggested', by: 'triage-agent (fake-model)' }],
    });
    expect(readFileSync(labelsYaml).equals(before)).toBe(true);
  });

  test('in GitHub Actions no log or model text is printed: a line "::..." there is a workflow command', async () => {
    const file = join(dir, 'record.json');
    const summary = join(dir, 'summary.md');
    writeFileSync(file, JSON.stringify(record()));
    const env = { GITHUB_STEP_SUMMARY: summary };
    const nasty = '::add-mask::x';
    await runCommand(
      ['triage', '--record', file],
      deps(new FakeModel(() => answer({ next_step: `look\n${nasty}` })), { env }),
    );
    await runCommand(
      ['triage', '--record', file],
      deps(new FakeModel(() => new ModelError('cli', `oops\n${nasty}`)), { env }),
    );
    expect(lines.join('\n')).not.toMatch(/^\s*::/m);
    expect(lines.join('\n')).toContain('1 suggested, 0 rejected');
    expect(readFileSync(summary, 'utf8')).toContain(nasty);
  });

  test('a failed call is red, says which kind, and suggests nothing', async () => {
    const file = join(dir, 'record.json');
    const summary = join(dir, 'summary.md');
    writeFileSync(file, JSON.stringify(record()));
    const code = await runCommand(
      ['triage', '--record', file],
      deps(new FakeModel(() => new ModelError('auth', 'detail for the log')), {
        env: { GITHUB_STEP_SUMMARY: summary },
      }),
    );
    expect(code).toBe(1);
    expect(readFileSync(summary, 'utf8')).toContain('failed (auth)');
    expect(readFileSync(summary, 'utf8')).not.toContain('detail for the log');
  });
});

describe('fetch', () => {
  const api = {
    getRun: () =>
      Promise.resolve({
        id: 5,
        run_attempt: 1,
        head_sha: 's',
        head_branch: 'main',
        event: 'push',
        status: 'completed',
        conclusion: 'failure',
        created_at: '2026-12-20T10:00:00Z',
      }),
    getRunAttempt: () => api.getRun(),
    listArtifacts: () => Promise.resolve([]),
    listJobs: () => Promise.resolve([]),
  } as unknown as ActionsApi & { getRun: () => Promise<unknown> };

  test('writes the record of the run', async () => {
    const out = join(dir, 'r', 'record.json');
    const env = { GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r' };
    await runCommand(
      ['fetch', '--run-id', '5', '--out', out],
      deps(always('x'), { env, makeApi: () => api }),
    );
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ run_id: 5, attempt: 1 });
  });

  test.each([['5; rm -rf /'], ['-1'], ['abc']])('run id %s is refused', async (id) => {
    await expect(
      runCommand(['fetch', `--run-id`, id, '--out', 'x'], deps(always('x'))),
    ).rejects.toThrow('--run-id');
  });

  test('needs a token', async () => {
    await expect(
      runCommand(['fetch', '--run-id', '5', '--out', 'x'], deps(always('x'))),
    ).rejects.toThrow('GITHUB_TOKEN');
  });
});

test('check-cli is red when one check fails; an unknown command is refused', async () => {
  const check = (ok: boolean) =>
    deps(always('x'), {
      checkCli: () =>
        Promise.resolve([{ name: 'the only tool is the answer form', ok, detail: '' }]),
    });
  expect(await runCommand(['check-cli'], check(true))).toBe(0);
  expect(await runCommand(['check-cli'], check(false))).toBe(1);
  expect(await runCommand(['label'], check(true))).toBe(2);
  expect(await runCommand([], check(true))).toBe(0);
});
