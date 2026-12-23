/** The model's answer: its form, and the rules a generated test must meet before it counts. */
import { readBugAnswer } from '../../src/bug-tests/answer';
import { BUG_SYSTEM_PROMPT } from '../../src/bug-tests/prompt';
import { staticProblems, textProblems } from '../../src/bug-tests/rules';
import { bugAnswer, GOOD_TEST } from '../support/bug-tests';

describe('the form of the answer', () => {
  test('one to three tests, each with a one-line reason, and the gaps', () => {
    const answer = readBugAnswer(bugAnswer([GOOD_TEST, GOOD_TEST]));
    expect(answer).toMatchObject({ ok: true });
    if (!answer.ok) throw new Error(answer.problem);
    expect(answer.tests).toHaveLength(2);
    expect(answer.untested[0]).toMatchObject({ platform: 'android' });
  });

  test.each([
    ['not JSON', 'Here are the tests:', /not JSON/],
    ['no test', bugAnswer([]), /tests/],
    ['four tests', bugAnswer([GOOD_TEST, GOOD_TEST, GOOD_TEST, GOOD_TEST]), /tests/],
    ['a reason of two lines', bugAnswer([GOOD_TEST], { reason: 'one\ntwo' }), /reason/],
    ['a stray field', bugAnswer([GOOD_TEST], { patch: 'x' }), /patch/],
  ])('%s is rejected whole, never repaired', (_what, text, problem) => {
    const answer = readBugAnswer(text);
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.problem).toMatch(problem);
  });
});

describe('the rules read from the text', () => {
  test('a plain test has no problem', () => {
    expect(textProblems(GOOD_TEST)).toEqual([]);
  });

  test.each([
    ['a Node module', "import fs from 'node:fs';", /imports node:fs/],
    ['a dynamic import', "await import('node:net');", /imports node:net/],
    ['require', "require('child_process');", /imports child_process/],
    ['an import whose name is computed', 'await import(name);', /computed/],
    ['an existing test', "import '../component/app.test';", /imports/],
    ['a mock of the code under test', "jest.mock('../../src/app/flags');", /jest\.mock/],
    ['a longer timeout', 'jest.setTimeout(60000);', /jest\.setTimeout/],
    ['a retry', 'jest.retryTimes(3);', /jest\.retryTimes/],
    ['a snapshot', 'expect(x).toMatchInlineSnapshot();', /snapshot/i],
    ['a switched-off rule', '// eslint-disable-next-line', /eslint-disable/],
    ['a silenced type error', '// @ts-expect-error', /@ts-/],
    ['a scenario id it does not implement', "test('VOTE-003: x', () => {});", /scenario id/],
  ])('%s breaks a rule', (_what, line, problem) => {
    expect(textProblems(`${GOOD_TEST}\n${line}\n`).join('\n')).toMatch(problem);
  });
});

describe('the prompt states the import rule as the judge applies it (run 1 of ADR 0019)', () => {
  const problems = (name: string) => textProblems(`import { x } from '${name}';`);

  test('every import the prompt allows is accepted', () => {
    const line = /^- Imports: only (.*?)\. /m.exec(BUG_SYSTEM_PROMPT)?.[1] ?? '';
    const allowed = [...line.matchAll(/'([^']+)'/g)].map((m) => m[1]!.replace('<name>', 'render'));
    expect(allowed).toEqual([
      '../helpers/render',
      'react',
      '@testing-library/react',
      '@testing-library/user-event',
    ]);
    for (const name of allowed) expect(problems(name)).toEqual([]);
  });

  test('what the prompt says is rejected, is', () => {
    expect(BUG_SYSTEM_PROMPT).toContain(
      "Any import from '../../src/...' is rejected, also of a type",
    );
    for (const name of ['../../src/app/flags', '../../src/components/App', '../helpers/render.tsx'])
      expect(problems(name)).toEqual([`rule: imports ${name}`]);
  });

  test("the prompt's own example meets the rules", () => {
    const example = /^import \{ event, msg \}[\s\S]*?^\}\);$/m.exec(BUG_SYSTEM_PROMPT)?.[0] ?? '';
    expect(example).toContain('expect(');
    expect(textProblems(example)).toEqual([]);
  });
});

describe('the rules read from ESLint and tsc', () => {
  const file = 'test/generated/x-1.test.tsx';
  const clean = {
    eslint: [{ filePath: `/repo/tv-web/${file}`, messages: [] }],
    tsc: '',
    tscCode: 0,
  };

  test('clean', () => {
    expect(staticProblems(clean, [file])).toEqual({ [file]: [] });
  });
  test('an ESLint error (the sleep and skip bans live there) and a type error go to their file', () => {
    const messages = [
      { ruleId: 'no-restricted-globals', severity: 2, message: 'rule 4: no fixed sleeps', line: 3 },
      { ruleId: 'x', severity: 1, message: 'only a warning', line: 3 },
    ];
    const other = 'test/generated/x-2.test.tsx';
    const problems = staticProblems(
      {
        eslint: [
          { filePath: `/repo/tv-web/${file}`, messages },
          { filePath: `/repo/tv-web/${other}`, messages: [] },
        ],
        tsc: `${other}(7,3): error TS2345: Argument of type\n  a second line\n`,
        tscCode: 2,
      },
      [file, other],
    );
    expect(problems[file]).toEqual(['lint: no-restricted-globals line 3: rule 4: no fixed sleeps']);
    expect(problems[other]).toEqual(['types: line 7: TS2345: Argument of type']);
  });
  test.each([
    ['ESLint gave no report', { ...clean, eslint: null }],
    ['a file was not linted', { ...clean, eslint: [] }],
    [
      'tsc failed for another reason',
      { ...clean, tscCode: 1, tsc: 'error TS5083: Cannot read file' },
    ],
  ])('%s: the check failed, which is not a clean result', (_what, output) => {
    expect(() => staticProblems(output, [file])).toThrow(/static check/);
  });
});
