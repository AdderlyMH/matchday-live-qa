import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli';
import type { Exec } from '../src/cli';
import { renderJunit } from '../src/junit';

const FIXTURES = path.join(__dirname, 'fixtures');

describe('renderJunit', () => {
  test('one testsuite per classname, escaped text, failure and skipped elements, totals', () => {
    const xml = renderJunit(
      [
        { classname: 'A', name: 'test_ok', time: 1.5, outcome: 'passed' },
        {
          classname: 'A',
          name: 'test_bad',
          time: 0.25,
          outcome: 'failed',
          message: 'x < y & "z"\nline 2',
        },
        { classname: 'B', name: 'test_skip', time: 0, outcome: 'skipped', message: 'not now' },
      ],
      'MatchdayLiveUITests',
    );
    expect(xml).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<testsuites name="MatchdayLiveUITests" tests="3" failures="1" errors="0" skipped="1" time="1.750">',
        '  <testsuite name="A" tests="2" failures="1" errors="0" skipped="0" time="1.750">',
        '    <testcase classname="A" name="test_ok" time="1.500"/>',
        '    <testcase classname="A" name="test_bad" time="0.250">',
        '      <failure message="x &lt; y &amp; &quot;z&quot;">x &lt; y &amp; "z"',
        'line 2</failure>',
        '    </testcase>',
        '  </testsuite>',
        '  <testsuite name="B" tests="1" failures="0" errors="0" skipped="1" time="0.000">',
        '    <testcase classname="B" name="test_skip" time="0.000">',
        '      <skipped message="not now"/>',
        '    </testcase>',
        '  </testsuite>',
        '</testsuites>',
        '',
      ].join('\n'),
    );
  });

  test('characters XML 1.0 cannot carry are replaced, not written', () => {
    const xml = renderJunit(
      [{ classname: 'A', name: 't', time: 0, outcome: 'failed', message: 'bad\u0001byte' }],
      'x',
    );
    expect(xml).toContain('bad\uFFFDbyte');
  });
});

describe('runCli', () => {
  let dir: string;
  const out: string[] = [];
  const err: string[] = [];
  const io = { log: (l: string) => out.push(l), error: (l: string) => err.push(l) };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'xcresult-to-junit-'));
    out.length = 0;
    err.length = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('convert: a saved JSON file to JUnit, on any OS, with the summary check', async () => {
    const target = path.join(dir, 'ios', 'MatchdayLiveUITests.xml');
    const code = await runCli(
      [
        'convert',
        path.join(FIXTURES, 'ui-run.json'),
        target,
        '--summary',
        path.join(FIXTURES, 'ui-run-summary.json'),
        '--strict',
      ],
      io,
    );
    expect([code, err]).toEqual([0, []]);
    const xml = readFileSync(target, 'utf8');
    expect(xml).toContain('name="test_VOTE_003_pollOpensExactlyAsAdBreakEnds__b"');
    expect(out).toEqual([
      `xcresult-to-junit: 3 tests (2 passed, 1 failed, 0 skipped) -> ${target}`,
    ]);
  });

  test('convert: the first real run gives exactly the JUnit file CI produced from it', async () => {
    const target = path.join(dir, 'MatchdayLiveUITests.xml');
    const code = await runCli(
      [
        'convert',
        path.join(FIXTURES, 'xcode-26.6-run.json'),
        target,
        '--summary',
        path.join(FIXTURES, 'xcode-26.6-run-summary.json'),
        '--strict',
      ],
      io,
    );
    expect([code, err]).toEqual([0, []]);
    const lf = (text: string) => text.replace(/\r\n/g, '\n');
    expect(lf(readFileSync(target, 'utf8'))).toBe(
      lf(readFileSync(path.join(FIXTURES, 'xcode-26.6-run.junit.xml'), 'utf8')),
    );
    expect(out).toEqual([
      `xcresult-to-junit: 16 tests (9 passed, 7 failed, 0 skipped) -> ${target}`,
    ]);
  });

  test('convert: a shape it does not know is exit 1 and no report', async () => {
    const bad = path.join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ testNodes: [{ name: 'x', nodeType: 'Gadget' }] }));
    const target = path.join(dir, 'out.xml');
    expect(await runCli(['convert', bad, target], io)).toBe(1);
    expect(err.join('\n')).toContain('unknown nodeType "Gadget"');
    expect(existsSync(target)).toBe(false);
  });

  test('convert: unreadable input is exit 1 with the file name', async () => {
    const broken = path.join(dir, 'broken.json');
    writeFileSync(broken, '{ not json');
    expect(await runCli(['convert', broken, path.join(dir, 'o.xml')], io)).toBe(1);
    expect(err[0]).toContain(`cannot read ${broken}`);
  });

  test('usage errors are exit 2', async () => {
    expect(await runCli([], io)).toBe(2);
    expect(await runCli(['convert', 'only-one'], io)).toBe(2);
    expect(await runCli(['convert', 'a', 'b', '--colour'], io)).toBe(2);
    expect(await runCli(['convert', 'a', 'b', '--summary'], io)).toBe(2);
    expect(await runCli(['explode', 'a', 'b'], io)).toBe(2);
    expect(err.every((l) => l.startsWith('usage') || l.includes('xcresult-to-junit'))).toBe(true);
  });

  test('bundle: runs xcresulttool, keeps the raw JSON first, then converts (strict)', async () => {
    const calls: string[][] = [];
    const exec: Exec = (command, args) => {
      calls.push([command, ...args]);
      const which = args.includes('summary') ? 'ui-run-summary.json' : 'ui-run.json';
      return Promise.resolve(readFileSync(path.join(FIXTURES, which), 'utf8'));
    };
    const outDir = path.join(dir, 'junit', 'ios');
    const rawDir = path.join(dir, 'raw');
    const code = await runCli(
      ['bundle', 'Run.xcresult', outDir, '--raw-dir', rawDir, '--strict'],
      io,
      exec,
    );
    expect([code, err]).toEqual([0, []]);
    expect(calls).toEqual([
      ['xcrun', 'xcresulttool', 'get', 'test-results', 'tests', '--path', 'Run.xcresult'],
      ['xcrun', 'xcresulttool', 'get', 'test-results', 'summary', '--path', 'Run.xcresult'],
    ]);
    expect(JSON.parse(readFileSync(path.join(rawDir, 'tests.json'), 'utf8'))).toHaveProperty(
      'testNodes',
    );
    expect(existsSync(path.join(rawDir, 'summary.json'))).toBe(true);
    expect(readFileSync(path.join(outDir, 'MatchdayLiveUITests.xml'), 'utf8')).toContain(
      '<testsuites',
    );
  });

  test('bundle: the raw JSON is kept even when the conversion fails', async () => {
    const exec: Exec = (_c, args) =>
      Promise.resolve(
        args.includes('summary')
          ? '{}'
          : JSON.stringify({ testNodes: [{ name: 'x', nodeType: 'Gadget' }] }),
      );
    const rawDir = path.join(dir, 'raw');
    expect(
      await runCli(['bundle', 'R.xcresult', path.join(dir, 'out'), '--raw-dir', rawDir], io, exec),
    ).toBe(1);
    expect(readFileSync(path.join(rawDir, 'tests.json'), 'utf8')).toContain('Gadget');
    expect(err.join('\n')).toContain('the raw JSON is in');
  });

  test('bundle: without --raw-dir the raw JSON goes next to the report', async () => {
    const exec: Exec = (_c, args) =>
      Promise.resolve(
        readFileSync(
          path.join(FIXTURES, args.includes('summary') ? 'ui-run-summary.json' : 'ui-run.json'),
          'utf8',
        ),
      );
    const outDir = path.join(dir, 'o');
    expect(await runCli(['bundle', 'R.xcresult', outDir], io, exec)).toBe(0);
    expect(existsSync(path.join(outDir, 'tests.json'))).toBe(true);
  });

  test('bundle: no xcrun (not macOS) is exit 1 and says so', async () => {
    const exec: Exec = () => {
      return Promise.reject(new Error('spawn xcrun ENOENT'));
    };
    expect(await runCli(['bundle', 'R.xcresult', path.join(dir, 'o')], io, exec)).toBe(1);
    expect(err.join('\n')).toContain(
      'xcrun xcresulttool failed (it runs on macOS only): spawn xcrun ENOENT',
    );
  });
});
