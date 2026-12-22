import { join } from 'node:path';
import {
  loadAlerts,
  loadLabels,
  loadQuarantine,
  loadRules,
  parseAlerts,
  parseLabels,
  parseQuarantine,
  parseRules,
} from '../../src/config';
import { classify, humanLabel, type FailureFacts } from '../../src/classify';

const root = join(__dirname, '..', '..');

function facts(partial: Partial<FailureFacts>): FailureFacts {
  return {
    kind: 'test',
    platform: 'ios',
    job: 'iOS UI tests (XCUITest on the simulator against live-sim, vote-service and net-switch)',
    step: 'UI tests on the simulator (shared scenarios and R-11 audits)',
    test: 'test_VOTE_001_memberVotesOnce',
    message: '',
    lines: [],
    tests_in_message: [],
    index: 3,
    run_id: 1,
    attempt: 1,
    pr: null,
    created_at: '2026-12-19T10:00:00Z',
    ...partial,
  };
}

describe('the committed rule files load', () => {
  test('classification.yaml, labels.yaml, alerts.yaml and test-plan/quarantine.yaml', () => {
    expect(loadRules(join(root, 'classification.yaml')).map((r) => r.id)).toContain(
      'ios-audit-timeout',
    );
    expect(loadLabels(join(root, 'labels.yaml')).length).toBeGreaterThanOrEqual(9);
    expect(loadAlerts(join(root, 'alerts.yaml')).map((a) => a.name)).toEqual([
      'main-pass-rate',
      'test-flake-rate',
      'job-p95-regression',
      'unlabelled-failures',
      'chaos-nightly',
      'quarantine-expired',
    ]);
    expect(loadQuarantine(join(root, '..', 'test-plan', 'quarantine.yaml'))).toEqual([]);
  });
});

describe('classification rules (suspected labels)', () => {
  const rules = loadRules(join(root, 'classification.yaml'));
  test.each([
    [
      'the macOS runner was not acquired',
      facts({
        kind: 'job',
        test: null,
        step: null,
        message: 'The job was not acquired by Runner of type hosted even after multiple attempts',
      }),
      'runner-not-acquired',
      'infra',
    ],
    [
      'Maven Central 429',
      facts({
        kind: 'job',
        platform: null,
        test: null,
        job: 'Android unit tests, lint and debug build (no emulator)',
        message:
          'Could not GET https://repo.maven.apache.org/maven2/a/b.pom. Received status code 429 from server: Too Many Requests',
      }),
      'maven-central-429',
      'infra',
    ],
    [
      'the iOS audit timeout',
      facts({
        test: 'test_pollOpenHasNoAccessibilityIssues',
        message:
          'Failed to perform accessibility audit: Error Domain=XCTDaemonErrorDomain Code=-56 "Audit failed to complete in time."',
      }),
      'ios-audit-timeout',
      'environment',
    ],
    [
      'FLAG-001 not ready, the first test of the run',
      facts({
        test: 'test_FLAG_001_pollsKillSwitch',
        index: 1,
        message:
          'MatchdayUITestCase.swift:223: failed - app ready (app-root, no banner, a match period): not within 20 s.',
      }),
      'first-test-not-ready',
      'environment',
    ],
    [
      'a control call timeout',
      facts({
        test: 'test_FLAG_001_x',
        index: 4,
        message:
          'Http.swift:111: failed: caught error: "POST http://127.0.0.1:5900/up: network error: The request timed out."',
      }),
      'control-call-timeout',
      'environment',
    ],
    [
      'a stale pact',
      facts({
        kind: 'job',
        platform: null,
        test: null,
        step: 'Pacts are not stale (the committed pacts are what the tests wrote)',
      }),
      'test-source-rules',
      'test',
    ],
  ])('%s', (_what, failure, rule, label) => {
    expect(classify(failure, rules)).toMatchObject({ rule, label });
  });

  test.each([
    [
      '"not within 20 s" on a later test (could be a product bug)',
      facts({ index: 2, message: 'poll-panel gone: not within 20 s.' }),
    ],
    ['an assertion', facts({ message: 'XCTAssertEqual failed: ("1") is not equal to ("0")' })],
    [
      'a timeout of a product endpoint',
      facts({ message: 'POST http://127.0.0.1:4100/votes: network error: The request timed out.' }),
    ],
    [
      'an audit finding (not a timeout) on tv-web',
      facts({ platform: 'tv-web', message: 'Code=-56 Audit failed to complete in time' }),
    ],
  ])('unmatched, never guessed as product: %s', (_what, failure) => {
    expect(classify(failure, rules)).toBeNull();
  });

  test('a rule may not suspect product, and its patterns must compile', () => {
    expect(() =>
      parseRules('rules: [{ id: x, label: product, reason: r, match: { message: a } }]'),
    ).toThrow(/label/);
    expect(() =>
      parseRules('rules: [{ id: x, label: test, reason: r, match: { message: "(" } }]'),
    ).toThrow(/rules.0.match.message: message: Invalid regular expression/);
    expect(() => parseRules('rules: [{ id: x, label: test, reason: r, match: {} }]')).toThrow(
      /at least one/,
    );
  });
});

describe('human labels', () => {
  const labels = loadLabels(join(root, 'labels.yaml'));

  test('the seeded VOTE-003 [a] label covers the iOS runs before the fix, not after', () => {
    const before = facts({
      test: 'test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a',
      message:
        'XCTAssertEqual failed: ("-") is not equal to ("poll") - the first frame without ad-overlay has poll-panel',
      created_at: '2026-12-20T08:00:00Z',
    });
    expect(humanLabel(before, labels)).toMatchObject({
      label: 'test',
      ref: 'PR #22 (commit 9d11b74)',
    });
    expect(humanLabel({ ...before, created_at: '2026-12-22T08:00:00Z' }, labels)).toBeNull();
    expect(
      humanLabel({ ...before, test: 'test_VOTE_003_pollOpensExactlyAsAdBreakEnds__b' }, labels),
    ).toBeNull();
    // Another cause in the same test and window is not that test bug.
    expect(
      humanLabel({ ...before, message: 'overlay v2 drawn: not within 20 s' }, labels),
    ).toBeNull();
  });

  test('by run id (and attempt), by pull request, by window', () => {
    const parsed = parseLabels(`
labels:
  - { run_id: 42, attempt: 2, test: 'VOTE', label: product, who: a, note: n, ref: r }
  - { pr: 7, job: '^Android', label: infra, who: a, note: n, ref: r }
`);
    expect(humanLabel(facts({ run_id: 42, attempt: 2 }), parsed)?.label).toBe('product');
    expect(humanLabel(facts({ run_id: 42, attempt: 1 }), parsed)).toBeNull();
    expect(humanLabel(facts({ pr: 7, job: 'Android instrumented tests' }), parsed)?.label).toBe(
      'infra',
    );
    expect(humanLabel(facts({ pr: 8, job: 'Android instrumented tests' }), parsed)).toBeNull();
  });

  test('an entry must say which runs and which failures', () => {
    expect(() =>
      parseLabels('labels: [{ test: a, label: test, who: a, note: n, ref: r }]'),
    ).toThrow(/run_id, pr or from/);
    expect(() => parseLabels('labels: [{ pr: 1, label: test, who: a, note: n, ref: r }]')).toThrow(
      /test, job, message or platform/,
    );
    expect(() =>
      parseLabels('labels: [{ pr: 1, test: a, label: flaky, who: a, note: n, ref: r }]'),
    ).toThrow(/label/);
    expect(parseLabels('labels: []')).toEqual([]);
  });
});

describe('alerts.yaml and quarantine.yaml', () => {
  test('an unknown metric or op is refused', () => {
    expect(() =>
      parseAlerts(
        'alerts: [{ name: a, metric: nope, window: { runs: 1 }, op: "<", threshold: 1, min_samples: 0, severity: high, description: d }]',
      ),
    ).toThrow(/metric/);
  });

  test('quarantine entries keep scenario, platform, owner, expiry and issue', () => {
    expect(
      parseQuarantine(`
- scenario: VOTE-002
  platform: tv-web
  owner: tv-web-team
  expires: 2027-01-31
  issue: https://github.com/example/repo/issues/1
`),
    ).toEqual([
      {
        scenario: 'VOTE-002',
        platform: 'tv-web',
        owner: 'tv-web-team',
        expires: '2027-01-31',
        issue: 'https://github.com/example/repo/issues/1',
      },
    ]);
    expect(parseQuarantine('')).toEqual([]);
  });
});
