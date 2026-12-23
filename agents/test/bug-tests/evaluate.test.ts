/** The scoring and the bar of ADR 0019, on hand-made results with known numbers. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUG_BAR, MAX_FULL_EVALS } from '../../src/bug-tests/bar';
import { judgeBar, scoreBugs } from '../../src/bug-tests/evaluate';
import type { BugResult } from '../../src/bug-tests/evaluate';
import { renderBugEval } from '../../src/bug-tests/report';
import type { Verdict } from '../../src/bug-tests/judge';

const verdict = (partial: Partial<Verdict> = {}): Verdict => ({
  file: 'test/generated/b-1.test.tsx',
  title: 't',
  reason: 'r',
  code: 'CODE',
  problems: [],
  valid: true,
  fixed_passes: 3,
  flaky: false,
  caught: true,
  bug_message: 'expect(received).toBe(expected)',
  siblings: [false, false],
  ...partial,
});
const bad = (partial: Partial<Verdict> = {}) =>
  verdict({ valid: false, caught: false, ...partial });
const result = (id: string, verdicts: Verdict[], partial: Partial<BugResult> = {}): BugResult => ({
  id,
  split: 'tune',
  risks: ['R-01'],
  report: 'It broke.',
  rejected: null,
  verdicts,
  untested: [],
  siblings: [
    { what: 'one', own: false, suite: true },
    { what: 'two', own: false, suite: false },
  ],
  scenarios: ['VOTE-005 (tv-web, android, ios)'],
  ...partial,
});
/** Eight bugs, `caught` of them with a valid test; the last three are held out. */
const eight = (caught: boolean[], extra: Verdict[] = []) =>
  caught.map((c, i) =>
    result(`b${i}`, [c ? verdict() : bad(), ...(i === 0 ? extra : [])], {
      split: i > 4 ? 'holdout' : 'tune',
    }),
  );
const T = true;
const F = false;

test('a bug is caught by one valid test; the rest are counted per test', () => {
  const s = scoreBugs([
    result('a', [verdict(), bad({ fixed_passes: 0 }), bad()]),
    result('b', [bad({ flaky: true, fixed_passes: 2 })], { split: 'holdout' }),
    result('c', [], { rejected: 'not JSON' }),
  ]);
  expect(s).toEqual({
    bugs: 3,
    caught: 1,
    holdout: 1,
    holdout_caught: 0,
    generated: 4,
    valid: 1,
    failed_on_fixed: 1,
    flaky: 1,
    rejected: 1,
  });
});

test('what the hand-written tests miss: by the tests of this bug, and by the whole suite', () => {
  const md = renderBugEval({
    ...report(eight([T, T, T, T, T, T, T, T])),
    results: [result('a', [verdict({ siblings: [true, true] })]), result('b', [verdict()])],
  });
  expect(md).toMatch(/\| a \|.*\| yes: 2 of 2 \(1 missed by the whole suite\) \|/);
  expect(md).toMatch(/\| b \|.*\| no \|/);
});

const report = (results: BugResult[]) => ({
  model: 'fake',
  prompt_id: 'abc',
  complete: true,
  stopped: null,
  calls: 8,
  cost_usd: 0,
  results,
});

describe('the bar', () => {
  test('passes at exactly the bar', () => {
    expect(judgeBar(report(eight([T, T, T, T, F, T, T, F]))).verdict).toBe('passed');
  });
  test.each([
    ['five of eight caught', eight([T, T, T, F, F, T, T, F])],
    ['one of three held-out bugs caught', eight([T, T, T, T, T, T, F, F])],
    [
      'too few valid tests',
      eight([T, T, T, T, T, T, T, T], [bad(), bad(), bad(), bad(), bad(), bad()]),
    ],
    ['a flaky test', eight([T, T, T, T, T, T, T, T], [bad({ flaky: true, fixed_passes: 1 })])],
    [
      'tests that fail on correct code',
      eight(
        [T, T, T, T, T, T, T, T],
        [1, 2, 3].map(() => bad({ fixed_passes: 0 })),
      ),
    ],
  ])('%s: failed', (_what, results) => {
    expect(judgeBar(report(results)).verdict).toBe('failed');
  });
  test('a part of the set decides nothing', () => {
    expect(judgeBar({ ...report(eight([T])), complete: false }).verdict).toBe('not decided');
  });

  test('ADR 0019 states these numbers', () => {
    const adr = readFileSync(
      join(__dirname, '..', '..', '..', 'docs', 'adr', '0019-bug-to-tests-agent.md'),
      'utf8',
    );
    for (const line of [
      `| bugs caught | at least ${BUG_BAR.caught_min} of 8 |`,
      `| held-out bugs caught | at least ${BUG_BAR.holdout_caught_min} of 3 |`,
      `| valid tests, of those generated | at least ${BUG_BAR.valid_rate_min.toFixed(2)} |`,
      `| tests that fail on the fixed code | at most ${BUG_BAR.failed_on_fixed_rate_max.toFixed(2)} |`,
      `| flaky tests | at most ${BUG_BAR.flaky_max} |`,
      `At most ${MAX_FULL_EVALS} full evals`,
    ])
      expect(adr).toContain(line);
  });
});

test('the report cannot be broken by text of the model', () => {
  const md = renderBugEval(
    report([
      result('a', [verdict({ title: 'x | y\n# z', reason: '![i](http://x) @someone' })], {
        untested: [{ platform: 'ios', where: 'a | b', why: '<img src=x>' }],
      }),
    ]),
  );
  expect(md).not.toMatch(/^# z/m);
  expect(md).not.toMatch(/!\[i\]\(|<img/);
});
