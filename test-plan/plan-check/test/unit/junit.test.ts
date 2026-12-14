import { parseJUnit } from '../../src/junit';

describe('parseJUnit', () => {
  test('reads every testcase with its outcome, in nested suites too', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="jest tests" tests="5" failures="1" errors="1">
  <testsuite name="e2e" tests="5">
    <testcase classname="vote" name="VOTE-001: votes once" time="1.2"/>
    <testcase classname="vote" name="VOTE-002: lost ack"><failure message="expected Voted">stack</failure></testcase>
    <testcase classname="vote" name="VOTE-004: late vote"><error message="crash"/></testcase>
    <testcase classname="sync" name="SYNC-003: duplicate"><skipped/></testcase>
    <testsuite name="nested">
      <testcase classname="focus" name="FOCUS-001: focus &amp; back [a]"/>
    </testsuite>
  </testsuite>
</testsuites>`;
    expect(parseJUnit(xml)).toEqual([
      { name: 'VOTE-001: votes once', classname: 'vote', outcome: 'passed' },
      { name: 'VOTE-002: lost ack', classname: 'vote', outcome: 'failed' },
      { name: 'VOTE-004: late vote', classname: 'vote', outcome: 'failed' },
      { name: 'SYNC-003: duplicate', classname: 'sync', outcome: 'skipped' },
      { name: 'FOCUS-001: focus & back [a]', classname: 'focus', outcome: 'passed' },
    ]);
  });

  test('a single testsuite root (Gradle style) and a missing classname', () => {
    const xml = `<testsuite name="x"><testcase name="VOTE_001_votesOnce"/></testsuite>`;
    expect(parseJUnit(xml)).toEqual([
      { name: 'VOTE_001_votesOnce', classname: '', outcome: 'passed' },
    ]);
  });

  test('a report with no testcases is an empty list', () => {
    expect(parseJUnit('<testsuites/>')).toEqual([]);
    expect(parseJUnit('<testsuites><testsuite name="empty"/></testsuites>')).toEqual([]);
  });

  test('a skipped test that also failed counts as failed', () => {
    const xml = `<testsuite><testcase name="A-001"><skipped/><failure/></testcase></testsuite>`;
    expect(parseJUnit(xml)[0]?.outcome).toBe('failed');
  });

  test.each([
    ['not XML', 'hello'],
    ['broken XML', '<testsuites><testcase name="x"></testsuites>'],
    ['another root element', '<html><body/></html>'],
    ['a testcase with no name', '<testsuite><testcase classname="x"/></testsuite>'],
  ])('%s throws a readable error', (_case, xml) => {
    expect(() => parseJUnit(xml)).toThrow(/JUnit/);
  });
});
