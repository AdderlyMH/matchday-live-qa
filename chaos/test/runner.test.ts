import { batchesFor, idPattern, parseArgs, selectionArgs, UsageError } from '../src/runner/args';
import {
  idOf,
  keyNumbers,
  outcomesById,
  readPrevious,
  renderMarkdown,
  summarise,
} from '../src/runner/summary';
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
    [['CH-2']],
    [['CH-1234']],
    [['--previous']],
    [['--fast']],
  ])('%j is a usage error', (argv) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
  });
});

describe('selecting experiments', () => {
  test('a prefix selects a group: CH-1 the browser experiments, CH-0 the protocol ones', () => {
    expect(parseArgs(['CH-1', 'ch-00', 'CH-003', '--previous', 'prev.json'])).toMatchObject({
      ids: ['CH-1', 'CH-00', 'CH-003'],
      previous: 'prev.json',
    });
    expect(parseArgs(['--previous=x.json']).previous).toBe('x.json');
    expect(idPattern('CH-1')).toBe('CH-1[0-9]{2}');
    expect(idPattern('CH-10')).toBe('CH-10[0-9]{1}');
    // On Windows Jest turns a backslash that is not followed by a regex
    // metacharacter into a path separator (replacePathSepForRegex), so a \d in a
    // path pattern matches nothing there: the selection must not contain one.
    expect(selectionArgs(['CH-1', 'CH-00']).join(' ')).not.toMatch(/\\[a-z]/i);
    expect(idPattern('CH-104')).toBe('CH-104');
    const path = new RegExp(selectionArgs(['CH-1'])[1] as string);
    expect(path.test('/repo/chaos/experiments/CH-105-kill.test.ts')).toBe(true);
    expect(path.test('/repo/chaos/experiments/CH-005-cut.test.ts')).toBe(false);
    const title = new RegExp(selectionArgs(['CH-1'])[3] as string);
    expect(title.test('CH-103: a cut [a]')).toBe(true);
  });

  test('batchesFor runs both batches by default, and only the batches the ids need', () => {
    expect(batchesFor([]).map((b) => [b.name, b.config, b.ids])).toEqual([
      ['protocol', 'jest.experiments.config.js', []],
      ['browser', 'jest.browser.config.js', []],
    ]);
    expect(batchesFor(['CH-1']).map((b) => [b.name, b.ids])).toEqual([['browser', ['CH-1']]]);
    expect(batchesFor(['CH-003', 'CH-101']).map((b) => [b.name, b.ids])).toEqual([
      ['protocol', ['CH-003']],
      ['browser', ['CH-101']],
    ]);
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

describe('summary: previous run and memory', () => {
  const one = (status: string) =>
    summarise(
      [{ iteration: 1, json: jest([{ file: 'CH-101-a.test.ts', title: 'CH-101: a', status }]) }],
      [RESULT('CH-101', 1, { skew: 0 })],
    );
  const meta = { started: 'x', repeat: 1, toxiproxy: '2.13.0' };

  test('a previous run adds a column with its verdict per experiment', () => {
    const md = renderMarkdown(one('passed'), {
      ...meta,
      previous: { label: 'run 41', summaries: one('failed') },
    });
    expect(md).toContain('Previous run: run 41.');
    expect(md).toContain(
      '| id | risk | hypothesis | result | previous | key numbers (last iteration) |',
    );
    expect(md).toContain('| CH-101 | R-03 | hypothesis of CH-101 | PASS 1/1 | FAIL 0/1 | skew=0 |');
  });

  test('without one the summary says why, and an experiment the previous run did not have shows none', () => {
    const missing = renderMarkdown(one('passed'), {
      ...meta,
      previous: { label: '', summaries: null, note: 'no completed run yet' },
    });
    expect(missing).toContain('Previous run: not shown (no completed run yet).');
    expect(missing).not.toContain('| previous |');
    const other = renderMarkdown(one('passed'), {
      ...meta,
      previous: { label: 'run 7', summaries: [] },
    });
    expect(other).toContain('| PASS 1/1 | none |');
  });

  test('memory peaks are listed per batch', () => {
    const md = renderMarkdown(one('passed'), {
      ...meta,
      memory: {
        browser: {
          dockerMiB: 300,
          chromeMiB: 900,
          chromeProcesses: 12,
          systemUsedMiB: 9000,
          systemTotalMiB: 16000,
          samples: 20,
        },
      },
    });
    expect(md).toContain('| browser | 300 MiB | 900 MiB | 12 | 9000 / 16000 MiB | 20 |');
  });

  test('readPrevious turns a missing or unreadable file into a note', () => {
    expect(readPrevious('a', () => '[]')).toEqual({ label: 'a', summaries: [] });
    expect(
      readPrevious('b', () => {
        throw new Error('ENOENT: no such file\nmore');
      }).note,
    ).toBe('no summary at b: ENOENT: no such file');
    expect(readPrevious('c', () => '{').note).toMatch(/^unreadable summary at c:/);
    expect(readPrevious('d', () => '{}').note).toBe(
      'unreadable summary at d: not a list of experiments',
    );
  });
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
