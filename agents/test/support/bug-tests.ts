import type { JestOutput, Sandbox, StaticOutput } from '../../src/bug-tests/sandbox';

export const GOOD_TEST = `import { AD_BREAK_END, msg } from '../helpers/fixtures';
import { renderApp } from '../helpers/render';

test('the player says it is playing again after the ad break', async () => {
  const app = renderApp();
  await app.connect();
  app.live(msg.event(AD_BREAK_END));
  expect(app.byId('player-state').textContent).toBe('playing');
});
`;

export const bugAnswer = (codes: string[], extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    tests: codes.map((code) => ({ reason: 'What a member sees.', code, ...extra })),
    untested: [{ platform: 'android', where: 'the ad break card', why: 'It has its own copy.' }],
  });

/** One Jest report with one test, in the shape Jest 30 writes. */
export const jestReport = (
  status: string,
  { matcher = false, message = 'Error: x', title = 'a test', file = '/repo/tv-web/test/x' } = {},
) => ({
  testResults: [
    {
      name: file,
      message: '',
      assertionResults: [
        {
          fullName: title,
          status,
          failureDetails:
            status === 'failed' ? [matcher ? { matcherResult: { pass: false } } : {}] : [],
          failureMessages: status === 'failed' ? [message] : [],
        },
      ],
    },
  ],
});

export type Outcome = 'pass' | 'assert' | 'throw' | 'broken' | 'timeout';

const output = (outcome: Outcome): JestOutput => {
  if (outcome === 'timeout') return { jest: null, timedOut: true, stderr: '' };
  if (outcome === 'broken')
    return {
      jest: { testResults: [{ name: '/x', message: 'SyntaxError', assertionResults: [] }] },
      timedOut: false,
      stderr: '',
    };
  const jest =
    outcome === 'pass'
      ? jestReport('passed')
      : jestReport('failed', { matcher: outcome === 'assert' });
  return { jest, timedOut: false, stderr: '' };
};

/** Says what a test does by its code and by the changed source (null: the fixed code). Runs nothing. */
export class FakeSandbox implements Sandbox {
  prepared = 0;
  /** The tests of each static check. */
  readonly checked: string[][] = [];
  readonly runs: { files: Record<string, string>; tests: string[] }[] = [];
  constructor(
    private readonly outcome: (code: string, changed: string | null, run: number) => Outcome,
    private readonly lint: (code: string) => string | null = () => null,
    /** The failing hand-written tests, by the changed source: "file|title". */
    private readonly suite: (changed: string | null) => string[] = () => [],
  ) {}
  prepare(): Promise<string> {
    this.prepared++;
    return Promise.resolve('sha256:fake');
  }
  static(files: Record<string, string>, tests: string[]): Promise<StaticOutput> {
    this.checked.push(tests);
    return Promise.resolve({
      eslint: tests.map((t) => {
        const problem = this.lint(files[`tv-web/${t}`] ?? '');
        return {
          filePath: `/repo/tv-web/${t}`,
          messages: problem ? [{ ruleId: 'r', severity: 2, message: problem, line: 1 }] : [],
        };
      }),
      tsc: '',
      tscCode: 0,
    });
  }
  jest(files: Record<string, string>, tests: string[]): Promise<JestOutput> {
    this.runs.push({ files, tests });
    const source = Object.entries(files).filter(([f]) => f.startsWith('tv-web/src/'));
    const changed = source.length === 0 ? null : source.map(([, text]) => text).join('\n');
    if (tests.length > 1) {
      const failed = this.suite(changed);
      const testResults = failed.length
        ? failed.map((f) => {
            const [file, title] = f.split('|');
            return jestReport('failed', { matcher: true, title, file: `/repo/tv-web/${file}` })
              .testResults[0];
          })
        : jestReport('passed').testResults;
      return Promise.resolve({ jest: { testResults }, timedOut: false, stderr: '' });
    }
    const code = files[`tv-web/${tests[0]}`] ?? '';
    const run = this.runs.filter((r) => r.tests[0] === tests[0]).length;
    return Promise.resolve(output(this.outcome(code, changed, run)));
  }
}
