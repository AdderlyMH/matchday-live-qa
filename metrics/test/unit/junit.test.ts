import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJUnit, scenarioIdOf } from '../../src/junit';

const fixture = (name: string): string =>
  readFileSync(join(__dirname, '..', 'fixtures', 'junit', name), 'utf8');

describe('scenarioIdOf (test-plan/FORMAT.md)', () => {
  test.each([
    ['VOTE-003: poll opens [a]', 'VOTE-003'],
    ['VOTE_003_pollOpens__a', 'VOTE-003'],
    ['test_FLAG_001_pollsKillSwitch', 'FLAG-001'],
    ['R11AccessibilityTests', null],
    ['test_preMatchHasNoAccessibilityIssues', null],
    ['xVOTE-003 is not one (a letter before it)', null],
  ])('%s -> %s', (name, id) => {
    expect(scenarioIdOf(name)).toBe(id);
  });
});

describe('parseJUnit', () => {
  test('the real first iOS CI run (tools/xcresult-to-junit fixture): 16 tests in report order', () => {
    const tests = parseJUnit(fixture('ios-first-run.xml'), 'ios');
    expect(tests).toHaveLength(16);
    expect(tests[0]).toEqual({
      platform: 'ios',
      scenario: 'FLAG-001',
      name: 'test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting',
      classname: 'FlagAndFocusTests',
      index: 1,
      result: 'failed',
      duration_s: 53.134,
      message:
        'Http.swift:111: failed: caught error: "POST http://127.0.0.1:5900/up: network error: The request timed out."',
    });
    expect(tests.filter((t) => t.result === 'failed')).toHaveLength(7);
    expect(tests.map((t) => t.index)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    const audit = tests.find((t) => t.name === 'test_pollOpenHasNoAccessibilityIssues');
    expect(audit?.scenario).toBeNull();
    expect(audit?.message?.length).toBeLessThanOrEqual(500);
    expect(audit?.message).toContain('accessibility audit (poll open), 17 issue(s): | ');
  });

  test('failure, error and skipped; a nameless case is dropped; an empty time is null', () => {
    const tests = parseJUnit(fixture('tv-web-mixed.xml'), 'tv-web', 10);
    expect(tests.map((t) => [t.index, t.scenario, t.result, t.duration_s])).toEqual([
      [10, 'VOTE-001', 'passed', 3.2],
      [11, 'VOTE-003', 'failed', 4.5],
      [12, 'SYNC-003', 'skipped', null],
      [13, null, 'failed', 1],
    ]);
    expect(tests[1]?.message).toBe(
      'Error: expected the poll within one frame | at Object.<anonymous> (e2e/vote.test.ts:41:7)',
    );
    expect(tests[3]?.message).toBe('boom');
  });

  test('a single <testsuite> root', () => {
    const xml =
      '<testsuite name="s"><testcase name="VOTE_001_x" classname="c" time="1"/></testsuite>';
    expect(parseJUnit(xml, 'android')).toMatchObject([{ scenario: 'VOTE-001', result: 'passed' }]);
  });

  test('a failure body that differs from its message keeps both', () => {
    const xml =
      '<testsuite><testcase name="a"><failure message="short">longer detail</failure></testcase></testsuite>';
    expect(parseJUnit(xml, 'ios')[0]?.message).toBe('short | longer detail');
  });

  test('broken XML and a wrong root are errors', () => {
    expect(() => parseJUnit('<testsuites><testsuite>', 'ios')).toThrow(/not valid JUnit XML/);
    expect(() => parseJUnit('<report/>', 'ios')).toThrow(/root element/);
  });
});
