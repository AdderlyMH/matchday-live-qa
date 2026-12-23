/** When a generated test counts: passes 3 times on the fixed code, fails on the bug with an assertion, meets the rules. */
import { judgeTests } from '../../src/bug-tests/judge';
import { FakeSandbox, GOOD_TEST } from '../support/bug-tests';
import type { Outcome } from '../support/bug-tests';

const BUG = { 'tv-web/src/a.ts': 'BUG' };
const judge = async (
  outcome: (code: string, changed: string | null, run: number) => Outcome,
  lint?: (code: string) => string | null,
  code = GOOD_TEST,
) => {
  const sandbox = new FakeSandbox(outcome, lint);
  const siblings = [{ 'tv-web/src/a.ts': 'SIB1' }, { 'tv-web/src/a.ts': 'SIB2' }];
  const [verdict] = await judgeTests(sandbox, {
    name: 'some-bug',
    tests: [{ reason: 'r', code }],
    bug: BUG,
    siblings,
  });
  return { verdict: verdict!, sandbox };
};
const onBug = (what: Outcome) => (_: string, changed: string | null) => (changed ? what : 'pass');

test('valid: 3 passes on the fixed code, an assertion on the bug', async () => {
  const { verdict, sandbox } = await judge((_, changed) => (changed === 'BUG' ? 'assert' : 'pass'));
  expect(verdict).toMatchObject({
    valid: true,
    problems: [],
    fixed_passes: 3,
    siblings: [false, false],
  });
  // 3 on the fixed code, 1 on the bug, 1 per sibling: each its own container.
  expect(sandbox.runs).toHaveLength(6);
  expect(sandbox.runs.every((r) => r.tests.length === 1)).toBe(true);
});

test('a sibling fault it catches is recorded', async () => {
  const { verdict } = await judge((_, changed) =>
    changed === 'BUG' || changed === 'SIB2' ? 'assert' : 'pass',
  );
  expect(verdict.siblings).toEqual([false, true]);
});

test.each<[string, (c: string, changed: string | null, run: number) => Outcome, RegExp, string]>([
  ['passes on the bug', () => 'pass', /passes on the bug/, 'no'],
  ['fails on the bug without an assertion', onBug('throw'), /not with an assertion/, 'no'],
  ['does not compile on the bug', onBug('broken'), /not with an assertion/, 'no'],
  ['times out on the bug', onBug('timeout'), /not with an assertion/, 'no'],
  ['fails on the fixed code', () => 'assert', /fails on the fixed code/, 'yes'],
  ['does not compile', () => 'broken', /fails on the fixed code/, 'yes'],
])('%s: not valid', async (_what, outcome, problem, failedOnFixed) => {
  const { verdict, sandbox } = await judge(outcome);
  expect(verdict.valid).toBe(false);
  expect(verdict.problems.join('\n')).toMatch(problem);
  expect(verdict.fixed_passes === 0).toBe(failedOnFixed === 'yes');
  // Sibling faults are only tried with a valid test.
  expect(sandbox.runs).toHaveLength(4);
});

test('passes only twice of three on the fixed code: flaky, not valid', async () => {
  const { verdict } = await judge((_, changed, run) => (changed || run === 2 ? 'assert' : 'pass'));
  expect(verdict).toMatchObject({ valid: false, flaky: true, fixed_passes: 2 });
});

test('each file is type-checked alone: with one syntax error, tsc reports no type error of any other file', async () => {
  const sandbox = new FakeSandbox(onBug('assert'));
  await judgeTests(sandbox, {
    name: 'some-bug',
    tests: [
      { reason: 'broken', code: "test('x', () => {" },
      { reason: 'r', code: GOOD_TEST },
    ],
    bug: BUG,
    siblings: [],
  });
  expect(sandbox.checked).toEqual([
    ['test/generated/some-bug-1.test.tsx'],
    ['test/generated/some-bug-2.test.tsx'],
  ]);
});

test('breaks a rule: not valid, also when it catches the bug', async () => {
  const { verdict } = await judge(onBug('assert'), () => 'rule 4: no fixed sleeps');
  expect(verdict).toMatchObject({ valid: false, fixed_passes: 3, caught: true });
  expect(verdict.problems.join()).toMatch(/rule 4/);
});

test('a rule read from the text counts too', async () => {
  const { verdict } = await judge(onBug('assert'), undefined, `${GOOD_TEST}\njest.retryTimes(2);`);
  expect(verdict).toMatchObject({ valid: false, caught: true });
});

test('without a bug to run on, nothing is called valid', async () => {
  const sandbox = new FakeSandbox(() => 'pass');
  const [verdict] = await judgeTests(sandbox, {
    name: 'new-bug',
    tests: [{ reason: 'r', code: GOOD_TEST }],
    bug: null,
    siblings: [],
  });
  expect(verdict).toMatchObject({ valid: false, caught: null, fixed_passes: 3 });
  expect(verdict!.problems.join()).toMatch(/not run on the bug/);
});
