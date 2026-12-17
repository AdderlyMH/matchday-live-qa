import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  bareName,
  checkSummary,
  ConversionError,
  convertTests,
  parseDuration,
} from '../src/convert';
import type { JunitCase } from '../src/convert';

const FIXTURES = path.join(__dirname, 'fixtures');
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));

/** The error a conversion throws (the test fails if it does not throw). */
function errorOf(run: () => unknown): ConversionError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConversionError) return error;
    throw error;
  }
  throw new Error('expected a ConversionError');
}

const brief = (cases: JunitCase[]) => cases.map((c) => [c.classname, c.name, c.outcome]);

describe('bareName', () => {
  test.each([
    [
      'test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a()',
      'test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a',
    ],
    ['contrast(of:against:)', 'contrast'],
    ['test_withArguments(_:)', 'test_withArguments'],
    ['testFoo() (iPhone 17)', 'testFoo'],
    ['  testSpaced()  ', 'testSpaced'],
    ['plainName', 'plainName'],
  ])('%s -> %s (no parentheses, no device)', (raw, bare) => {
    expect(bareName(raw)).toBe(bare);
  });

  test('a name that is only parentheses has no bare name', () => {
    expect(bareName('()')).toBe('');
  });
});

describe('parseDuration', () => {
  test.each([
    ['20s', 20],
    ['0.82s', 0.82],
    ['0,5s', 0.5],
    ['1m 52s', 112],
    ['1m 11.5s', 71.5],
    ['2m', 120],
    ['1h 2m 3s', 3723],
    ['250ms', 0.25],
    ['0s', 0],
  ])('%s is %d seconds', (text, seconds) => {
    expect(parseDuration(text)).toBeCloseTo(seconds, 6);
  });

  test.each(['', 'fast', '12', '1.2.3s', 's'])('%j is not a duration', (text) => {
    expect(parseDuration(text)).toBeNull();
  });
});

describe('convertTests', () => {
  test('a UI run: one case per test, classname = suite, bare names, time, failure text with the assertion', () => {
    const cases = convertTests(fixture('ui-run.json'));
    expect(brief(cases)).toEqual([
      ['Vote003Tests', 'test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a', 'passed'],
      ['Vote003Tests', 'test_VOTE_003_pollOpensExactlyAsAdBreakEnds__b', 'failed'],
      [
        'SyncTests',
        'test_SYNC_001_memberWhoJoinsMidMatchSeesTheRightStateWithNothingReplayed',
        'passed',
      ],
    ]);
    expect(cases.map((c) => c.time)).toEqual([20, 21, 0.82]);
    expect(cases[1]?.message).toBe(
      'Vote003Tests.swift:41: XCTAssertEqual failed: ("1") is not equal to ("0") - testhook-violations: I1 ad-overlay and poll-panel are present in the same frame',
    );
    expect(cases.some((c) => c.name.includes('iPhone'))).toBe(false);
  });

  test('the first real run (Xcode 26.6, iOS 26.5 simulator): 16 cases, 7 failed, real times, file:line messages', () => {
    const cases = convertTests(fixture('xcode-26.6-run.json'), { strict: true });
    expect(cases).toHaveLength(16);
    expect(cases.filter((c) => c.outcome === 'failed').map((c) => c.name)).toEqual([
      'test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting',
      'test_FOCUS_001_focusFollowsThePollAndIsNeverLost',
      'test_adBreakHasNoAccessibilityIssues',
      'test_pollOpenHasNoAccessibilityIssues',
      'test_preMatchHasNoAccessibilityIssues',
      'test_reconnectingHasNoAccessibilityIssues',
      'test_resultsHaveNoAccessibilityIssues',
    ]);
    expect(new Set(cases.map((c) => c.classname))).toEqual(
      new Set([
        'FlagAndFocusTests',
        'R11AccessibilityTests',
        'SyncTests',
        'Vote003Tests',
        'VoteTests',
      ]),
    );
    // durationInSeconds, not the rounded "53s".
    expect(cases[0]?.time).toBeCloseTo(53.1336, 4);
    // Xcode 26.6 puts the location at the start of the message (no sourceLocation).
    expect(cases[0]?.message).toBe(
      'Http.swift:111: failed: caught error: "POST http://127.0.0.1:5900/up: network error: The request timed out."',
    );
    expect(cases.some((c) => c.name.endsWith(')'))).toBe(false);
    expect(() => checkSummary(cases, fixture('xcode-26.6-run-summary.json'))).not.toThrow();
  });

  test('skipped, a skip message, a skip without one, and an expected failure (which passed)', () => {
    const cases = convertTests(fixture('skipped.json'));
    expect(brief(cases)).toEqual([
      ['R11AccessibilityTests', 'testPreMatchHasNoAccessibilityIssues', 'skipped'],
      ['R11AccessibilityTests', 'testReconnectingHasNoAccessibilityIssues', 'skipped'],
      ['R11AccessibilityTests', 'testKnownIssue', 'passed'],
    ]);
    expect(cases[0]?.message).toBe('Test skipped - the audit needs iOS 17');
    expect(cases[1]?.message).toBe('skipped');
    expect(cases[1]?.time).toBe(0);
  });

  test('repetitions and devices: one case per test (never per run or device), the failed run named in the message', () => {
    const cases = convertTests(fixture('repetitions.json'));
    expect(brief(cases)).toEqual([
      ['VoteTests', 'test_VOTE_002_lostAnswerIsRetriedWithTheSameKeyAndCountedOnce', 'failed'],
      ['VoteTests', 'test_VOTE_001_memberVotesOnceAndTheVoteIsCountedOnce', 'passed'],
    ]);
    expect(cases[0]?.message).toBe(
      'Repetition 2: XCTAssertEqual failed: ("2") is not equal to ("1") - every attempt carries the same Idempotency-Key' +
        ' (/Users/runner/work/matchday-live-qa/ios/MatchdayLive/UITests/VoteTests.swift:88)',
    );
    expect(cases[1]?.time).toBe(12.25); // durationInSeconds wins over the rounded text
  });

  test('parameterised tests: the bare function name, failures from nested argument runs; nested suites join with a dot', () => {
    const cases = convertTests(fixture('parameterised.json'));
    expect(brief(cases)).toEqual([
      ['PaletteTests', 'contrast', 'failed'],
      ['Nested.Inner', 'test_inner', 'passed'],
    ]);
    expect(cases[0]?.message).toBe(
      'muted, surface / Test Case Run 1: Expectation failed: (ratio → 4.1) >= 4.5',
    );
    expect(cases[0]?.time).toBeCloseTo(0.004, 6);
    expect(cases[1]?.time).toBeCloseTo(0.25, 6);
  });

  test('a failure outside any test (the runner crashed) is a failed case, never dropped', () => {
    expect(convertTests(fixture('bundle-failure.json'))).toEqual([
      {
        classname: 'MatchdayLiveUITests',
        name: 'bundleFailure',
        time: 0,
        outcome: 'failed',
        message: 'Test crashed with signal kill before starting test execution.',
      },
    ]);
  });

  test('a failed case with no failure message still says why', () => {
    const tree = {
      testNodes: [
        {
          name: 'S',
          nodeType: 'Test Suite',
          children: [{ name: 'test_x()', nodeType: 'Test Case', result: 'Failed' }],
        },
      ],
    };
    expect(convertTests(tree)[0]?.message).toBe('failed (xcresulttool gave no failure message)');
  });

  describe('fails loudly, with the path of the offending node and its first 40 lines', () => {
    const suite = (testCase: unknown) => ({
      testNodes: [{ name: 'S', nodeType: 'Test Suite', children: [testCase] }],
    });

    test('an unknown nodeType', () => {
      const error = errorOf(() => convertTests(suite({ name: 'x', nodeType: 'Test Gadget' })));
      expect(error.message).toContain('unknown nodeType "Test Gadget"');
      expect(error.message).toContain('at testNodes[0].children[0]');
      expect(error.message).toContain('"nodeType": "Test Gadget"');
    });

    test('a node with no name', () => {
      const error = errorOf(() => convertTests(suite({ nodeType: 'Test Case', result: 'Passed' })));
      expect(error.message).toContain('a node has no "name" string at testNodes[0].children[0]');
    });

    test('a test case with no result or an unknown result', () => {
      expect(
        errorOf(() => convertTests(suite({ name: 't()', nodeType: 'Test Case' }))).message,
      ).toContain('a test case has no "result"');
      expect(
        errorOf(() =>
          convertTests(suite({ name: 't()', nodeType: 'Test Case', result: 'unknown' })),
        ).message,
      ).toContain('unknown result "unknown"');
    });

    test('a duration it cannot read', () => {
      const error = errorOf(() =>
        convertTests(
          suite({ name: 't()', nodeType: 'Test Case', result: 'Passed', duration: 'quick' }),
        ),
      );
      expect(error.message).toContain('cannot read duration "quick"');
    });

    test('a test case outside any suite, or a suite inside a test case', () => {
      expect(
        errorOf(() =>
          convertTests({ testNodes: [{ name: 't()', nodeType: 'Test Case', result: 'Passed' }] }),
        ).message,
      ).toContain('a test case outside any test suite');
      expect(
        errorOf(() =>
          convertTests(
            suite({
              name: 't()',
              nodeType: 'Test Case',
              result: 'Passed',
              children: [{ name: 'S2', nodeType: 'Test Suite' }],
            }),
          ),
        ).message,
      ).toContain('"Test Suite" inside a test case');
    });

    test('no test cases at all (an empty report would look green)', () => {
      expect(errorOf(() => convertTests({ testNodes: [] })).message).toContain('no test cases');
    });

    test('a top level that is not the tests object', () => {
      expect(errorOf(() => convertTests([])).message).toContain('the top level is not an object');
      expect(errorOf(() => convertTests({ tests: [] })).message).toContain('no "testNodes" array');
    });

    test('children that are not an array, a node that is not an object', () => {
      expect(
        errorOf(() =>
          convertTests({ testNodes: [{ name: 'S', nodeType: 'Test Suite', children: {} }] }),
        ).message,
      ).toContain('"children" is not an array');
      expect(errorOf(() => convertTests({ testNodes: ['x'] })).message).toContain(
        'a node is not an object',
      );
    });

    test('the same test twice (two devices or configurations at the top) is refused, not merged', () => {
      const twice = {
        testNodes: [
          {
            name: 'S',
            nodeType: 'Test Suite',
            children: [{ name: 't()', nodeType: 'Test Case', result: 'Passed' }],
          },
          {
            name: 'S',
            nodeType: 'Test Suite',
            children: [{ name: 't()', nodeType: 'Test Case', result: 'Failed' }],
          },
        ],
      };
      expect(errorOf(() => convertTests(twice)).message).toContain('S.t appears twice');
    });

    test('the node dump stops after 40 lines', () => {
      const children = Array.from({ length: 30 }, (_, i) => ({
        name: `a${i}`,
        nodeType: 'Attachment',
      }));
      const error = errorOf(() =>
        convertTests(suite({ name: 'x', nodeType: 'Test Gadget', children })),
      );
      const dump = error.message.split('\n').slice(1);
      expect(dump).toHaveLength(41);
      expect(dump[40]).toMatch(/^… \d+ more lines$/);
    });
  });

  describe('--strict: unknown properties fail too (the first real run corrects the fixtures)', () => {
    test('an unknown node property', () => {
      const tree = {
        testNodes: [
          {
            name: 'S',
            nodeType: 'Test Suite',
            children: [{ name: 't()', nodeType: 'Test Case', result: 'Passed', colour: 'green' }],
          },
        ],
      };
      expect(convertTests(tree)).toHaveLength(1);
      expect(errorOf(() => convertTests(tree, { strict: true })).message).toContain(
        'unknown property "colour" at testNodes[0].children[0]',
      );
    });

    test('an unknown top-level property', () => {
      const tree = { testNodes: [], extra: 1 };
      expect(errorOf(() => convertTests(tree, { strict: true })).message).toContain(
        'unknown property "extra" at the top level',
      );
    });

    test('every fixture passes in strict mode', () => {
      for (const name of [
        'ui-run.json',
        'skipped.json',
        'repetitions.json',
        'parameterised.json',
        'bundle-failure.json',
      ]) {
        expect(() => convertTests(fixture(name), { strict: true })).not.toThrow();
      }
    });
  });
});

describe('checkSummary', () => {
  test('the summary agrees with the cases', () => {
    expect(() =>
      checkSummary(convertTests(fixture('ui-run.json')), fixture('ui-run-summary.json')),
    ).not.toThrow();
  });

  test('a disagreement fails with both counts', () => {
    const cases = convertTests(fixture('ui-run.json')).slice(0, 2);
    const error = errorOf(() => checkSummary(cases, fixture('ui-run-summary.json')));
    expect(error.message).toContain(
      'summary says 3 tests (2 passed, 1 failed, 0 skipped, 0 expected failures)',
    );
    expect(error.message).toContain('the converted report has 2 (1 passed, 1 failed, 0 skipped)');
  });

  test('a summary without the counts fails', () => {
    expect(errorOf(() => checkSummary([], { title: 'x' })).message).toContain(
      '"totalTestCount" is not a number',
    );
    expect(errorOf(() => checkSummary([], [])).message).toContain('the summary is not an object');
  });
});
