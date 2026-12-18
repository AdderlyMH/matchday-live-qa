import { parseArgs, selectionArgs, UsageError } from '../src/runner/args';
import { idOf, keyNumbers, outcomesById, renderMarkdown, summarise } from '../src/runner/summary';
import type { JestJson, ResultFile } from '../src/runner/summary';

describe('parseArgs', () => {
  test('defaults: every experiment once, on a fresh stack', () => {
    expect(parseArgs([])).toEqual({
      ids: [],
      repeat: 1,
      keepStack: false,
      clear: false,
      help: false,
    });
  });

  test('ids (any case, deduplicated), --repeat in both forms, --keep-stack, --clear, --help', () => {
    expect(
      parseArgs(['CH-003', 'ch-001', 'CH-003', '--repeat', '5', '--keep-stack']),
    ).toMatchObject({
      ids: ['CH-003', 'CH-001'],
      repeat: 5,
      keepStack: true,
    });
    expect(parseArgs(['--repeat=2', '--clear', '-h'])).toMatchObject({
      repeat: 2,
      clear: true,
      help: true,
    });
    expect(parseArgs(['--help']).help).toBe(true);
  });

  test.each([
    [['--repeat', '0']],
    [['--repeat', '21']],
    [['--repeat']],
    [['--repeat=x']],
    [['CH-1']],
    [['--fast']],
  ])('%j is a usage error', (argv) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
  });
});

test('selectionArgs picks the experiments by file and by test title', () => {
  expect(selectionArgs([])).toEqual([]);
  const args = selectionArgs(['CH-001', 'CH-003']);
  expect(args).toEqual([
    '--testPathPatterns',
    'experiments[\\\\/](CH-001|CH-003)-',
    '--testNamePattern',
    '^(CH-001|CH-003):',
  ]);
  const path = new RegExp(args[1] as string);
  expect(path.test('C:\\repo\\chaos\\experiments\\CH-003-vote-burst.test.ts')).toBe(true);
  expect(path.test('/repo/chaos/experiments/CH-001-lost.test.ts')).toBe(true);
  expect(path.test('/repo/chaos/experiments/CH-002-late.test.ts')).toBe(false);
});

function jest(
  tests: { file: string; title: string; status: string; message?: string }[],
): JestJson {
  const files = [...new Set(tests.map((t) => t.file))];
  return {
    testResults: files.map((file) => ({
      name: `/repo/chaos/experiments/${file}`,
      assertionResults: tests
        .filter((t) => t.file === file)
        .map((t) => ({
          title: t.title,
          status: t.status,
          failureMessages: t.message ? [t.message] : [],
        })),
    })),
  };
}

const RESULT = (
  id: string,
  iteration: number,
  numbers: Record<string, unknown> = {},
): ResultFile => ({
  id,
  risk: 'R-03',
  hypothesis: `hypothesis of ${id}`,
  fault: 'a fault',
  iteration,
  numbers,
});

describe('summary', () => {
  test('idOf finds the experiment id', () => {
    expect(idOf('CH-007: a client …')).toBe('CH-007');
    expect(idOf('CH-005-live-sliced.test.ts')).toBe('CH-005');
    expect(idOf('no id')).toBeNull();
  });

  test('outcomesById groups the tests of each experiment, and a file that did not run is an error', () => {
    const json: JestJson = {
      testResults: [
        ...jest([
          { file: 'CH-007-x.test.ts', title: 'CH-007: case 1', status: 'passed' },
          {
            file: 'CH-007-x.test.ts',
            title: 'CH-007: case 2',
            status: 'failed',
            message:
              'Error: expect(received).toBe(expected)\n\n\u001b[31mExpected: "reset"\u001b[39m\nReceived: "resumed"\n\n  128 |\n> 130 |     expect(x)\n    at stack',
          },
        ]).testResults,
        {
          name: 'C:\\repo\\chaos\\experiments\\CH-009-y.test.ts',
          testExecError: { message: 'Cannot find module x\n    at require (stack)' },
          assertionResults: [],
        },
        {
          name: '/repo/chaos/experiments/CH-010-z.test.ts',
          failureMessage: 'beforeAll failed',
          assertionResults: [],
        },
        {
          name: '/repo/other.test.ts',
          testExecError: { message: 'x' },
          assertionResults: [{ title: 'no id', status: 'passed', failureMessages: [] }],
        },
      ],
    };
    const byId = outcomesById(json);
    expect(byId.get('CH-007')).toEqual([
      { title: 'CH-007: case 1', status: 'passed', message: '' },
      {
        title: 'CH-007: case 2',
        status: 'failed',
        message: 'Error: expect(received).toBe(expected) Expected: "reset" Received: "resumed"',
      },
    ]);
    expect(byId.get('CH-009')).toEqual([
      {
        title: 'CH-009: the experiment did not run',
        status: 'error',
        message: 'Cannot find module x',
      },
    ]);
    expect(byId.get('CH-010')?.[0]?.status).toBe('error');
    expect([...byId.keys()]).toEqual(['CH-007', 'CH-009', 'CH-010']);
  });

  test('a long failure message is cut to one line of at most 300 characters', () => {
    const message = outcomesById(
      jest([
        {
          file: 'CH-001-a.test.ts',
          title: 'CH-001: a',
          status: 'failed',
          message: 'x'.repeat(400),
        },
      ]),
    ).get('CH-001')?.[0]?.message;
    expect(message).toHaveLength(300);
    expect(message?.endsWith('…')).toBe(true);
  });

  test('summarise counts passed iterations per experiment: pass, fail or flaky', () => {
    const run = (iteration: number, ch2: string) => ({
      iteration,
      json: jest([
        { file: 'CH-001-a.test.ts', title: 'CH-001: a', status: 'passed' },
        { file: 'CH-002-b.test.ts', title: 'CH-002: b', status: ch2 },
        { file: 'CH-003-c.test.ts', title: 'CH-003: c', status: 'failed' },
      ]),
    });
    const summaries = summarise(
      [run(1, 'passed'), run(2, 'failed')],
      [RESULT('CH-001', 1, { n: 1 }), RESULT('CH-001', 2, { n: 2 }), RESULT('CH-002', 1)],
    );
    expect(summaries.map((s) => [s.id, s.verdict, s.passed, s.iterations.length])).toEqual([
      ['CH-001', 'pass', 2, 2],
      ['CH-002', 'flaky', 1, 2],
      ['CH-003', 'fail', 0, 2],
    ]);
    expect(summaries[0]?.iterations.map((i) => i.numbers)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(summaries[0]?.hypothesis).toBe('hypothesis of CH-001');
    expect(summaries[2]).toMatchObject({ risk: '?', hypothesis: '?' });
  });

  test('keyNumbers renders scalars and objects on one line, cut at a maximum', () => {
    expect(keyNumbers({ a: 1, b: { p50: 2 }, c: 'x' })).toBe('a=1; b={"p50":2}; c=x');
    expect(keyNumbers({ long: 'y'.repeat(50) }, 20)).toHaveLength(20);
  });

  test('renderMarkdown: one row per experiment and the failures to label', () => {
    const summaries = summarise(
      [
        {
          iteration: 1,
          json: jest([
            {
              file: 'CH-001-a.test.ts',
              title: 'CH-001: a',
              status: 'failed',
              message: 'boom | here',
            },
          ]),
        },
      ],
      [RESULT('CH-001', 1, { total: 3 })],
    );
    const md = renderMarkdown(summaries, {
      started: '2026-12-17T00:00:00Z',
      repeat: 1,
      toxiproxy: '2.13.0',
    });
    expect(md).toContain('| CH-001 | R-03 | hypothesis of CH-001 | FAIL 0/1 | total=3 |');
    expect(md).toContain('## Failures');
    expect(md).toContain('- iteration 1, CH-001: a: boom | here');
    expect(md).toContain('Toxiproxy 2.13.0');
    const clean = renderMarkdown(
      summarise(
        [
          {
            iteration: 1,
            json: jest([{ file: 'CH-001-a.test.ts', title: 'CH-001: a', status: 'passed' }]),
          },
        ],
        [],
      ),
      {
        started: 'x',
        repeat: 1,
        toxiproxy: 'y',
      },
    );
    expect(clean).toContain('PASS 1/1');
    expect(clean).not.toContain('## Failures');
  });
});
