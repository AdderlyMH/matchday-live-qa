import path from 'node:path';
import { runPlanCheck } from '../../src/plan-check';
import type { PlanCheckResult, Platform, Status } from '../../src/types';

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const REPO = path.join(FIXTURES, 'repo');
const TODAY = '2026-12-14';

function check(
  situation: string,
  options: { quarantine?: string; activePlatforms?: Platform[] } = {},
) {
  return runPlanCheck({
    root: REPO,
    reportsDir: path.join(FIXTURES, 'junit-reports', situation),
    today: TODAY,
    ...(options.quarantine
      ? { quarantineFile: path.join(FIXTURES, 'quarantine', `${options.quarantine}.yaml`) }
      : {}),
    ...(options.activePlatforms ? { activePlatforms: options.activePlatforms } : {}),
  });
}

function cell(result: PlanCheckResult, id: string, platform: Platform) {
  const row = result.rows.find((r) => r.id === id);
  if (!row) throw new Error(`no row ${id}`);
  return row.cells[platform];
}

function statuses(result: PlanCheckResult): Record<string, Record<Platform, Status>> {
  return Object.fromEntries(
    result.rows.map((r) => [
      r.id,
      {
        'tv-web': r.cells['tv-web'].status,
        android: r.cells.android.status,
        ios: r.cells.ios.status,
      },
    ]),
  );
}

const codes = (result: PlanCheckResult, level: 'error' | 'warning') =>
  result.problems.filter((p) => p.level === level).map((p) => p.code);

describe('plan-check over the fixture repo', () => {
  test('all green: every listed active platform passes, ios is planned, exit 0', () => {
    const result = check('all-green');
    expect(result.exitCode).toBe(0);
    expect(result.problems).toEqual([]);
    expect(result.activePlatforms).toEqual(['tv-web', 'android']);
    expect(statuses(result)).toEqual({
      'AXE-001': { 'tv-web': 'passed', android: 'not-applicable', ios: 'not-applicable' },
      'SYNC-003': { 'tv-web': 'passed', android: 'passed', ios: 'not-applicable' },
      'VOTE-001': { 'tv-web': 'passed', android: 'passed', ios: 'planned' },
      'VOTE-003': { 'tv-web': 'passed', android: 'passed', ios: 'planned' },
    });
    expect(cell(result, 'VOTE-003', 'android').tests).toEqual([
      'VOTE_003_pollOpensAsAdEnds__a',
      'VOTE_003_pollOpensAsAdEnds__b',
    ]);
  });

  test('rows are sorted by id', () => {
    expect(check('all-green').rows.map((r) => r.id)).toEqual([
      'AXE-001',
      'SYNC-003',
      'VOTE-001',
      'VOTE-003',
    ]);
  });

  test('a P0 missing on an active platform it lists fails', () => {
    const result = check('p0-missing');
    expect(cell(result, 'VOTE-001', 'android').status).toBe('missing');
    expect(result.exitCode).toBe(1);
    expect(result.problems).toContainEqual(
      expect.objectContaining({
        level: 'error',
        code: 'p0-missing',
        message: 'P0 scenario VOTE-001 has no test on android',
      }),
    );
  });

  test('a P1 missing is a warning only', () => {
    const result = check('p1-missing');
    expect(cell(result, 'AXE-001', 'tv-web').status).toBe('missing');
    expect(result.exitCode).toBe(0);
    expect(codes(result, 'warning')).toEqual(['missing']);
  });

  test('a test id that is not a scenario (a typo) fails, naming the report and the test', () => {
    const result = check('typo-id');
    expect(result.exitCode).toBe(1);
    const problem = result.problems.find((p) => p.code === 'unknown-scenario-id');
    expect(problem?.message).toMatch(
      /^tv-web .*e2e\.xml: test "VOTE-030: typo in the id" names VOTE-030/,
    );
  });

  test('order: both with only the [a] variant is missing, and fails for a P0', () => {
    const result = check('both-only-a');
    expect(cell(result, 'VOTE-003', 'tv-web')).toMatchObject({
      status: 'missing',
      detail: 'only [a]; needs [a] and [b]',
    });
    expect(result.exitCode).toBe(1);
  });

  test('order: both with a failed [b] is failed', () => {
    const result = check('both-b-failed');
    expect(cell(result, 'VOTE-003', 'tv-web')).toMatchObject({
      status: 'failed',
      detail: '[b] failed',
    });
  });

  test('order: both with a test that has no suffix: not counted, and a warning says why', () => {
    const result = check('no-suffix');
    expect(cell(result, 'VOTE-003', 'tv-web').status).toBe('missing');
    expect(codes(result, 'warning')).toContain('missing-variant-suffix');
    expect(result.exitCode).toBe(1);
  });

  test('a failed test shows as failed (the test job itself fails the build)', () => {
    const result = check('failed');
    expect(cell(result, 'VOTE-001', 'tv-web')).toMatchObject({
      status: 'failed',
      detail: '1 of 1 failed',
    });
    expect(result.exitCode).toBe(0);
  });

  test('skipped-only is a loophole: counted as missing; a P0 fails, a P1 warns', () => {
    const result = check('skipped-only');
    expect(cell(result, 'VOTE-001', 'tv-web').status).toBe('skipped-only');
    expect(cell(result, 'SYNC-003', 'tv-web').status).toBe('skipped-only');
    expect(result.exitCode).toBe(1);
    expect(result.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          code: 'p0-missing',
          message:
            'P0 scenario VOTE-001 has only skipped tests on tv-web (a skipped test proves nothing)',
        }),
        expect.objectContaining({
          level: 'warning',
          code: 'missing',
          message:
            'P1 scenario SYNC-003 has only skipped tests on tv-web (a skipped test proves nothing)',
        }),
      ]),
    );
  });

  test('an active platform with no report folder cannot be verified: fail', () => {
    const result = check('no-reports');
    expect(result.exitCode).toBe(1);
    expect(result.problems).toContainEqual(
      expect.objectContaining({ level: 'error', code: 'no-reports' }),
    );
    expect(cell(result, 'VOTE-001', 'android').status).toBe('missing');
  });

  test('an active platform folder with no XML files in it: fail', () => {
    const result = check('empty-folder');
    expect(result.problems).toContainEqual(
      expect.objectContaining({ code: 'no-reports', message: expect.stringContaining('android') }),
    );
  });

  test('a report that is not valid JUnit XML fails, naming the file', () => {
    const result = check('broken-xml');
    expect(result.exitCode).toBe(1);
    expect(result.problems).toContainEqual(
      expect.objectContaining({
        code: 'bad-report',
        message: expect.stringMatching(/e2e\.xml.*JUnit/),
      }),
    );
  });

  test('a test on a platform its scenario does not list is a warning', () => {
    const result = check('extra-platform');
    expect(result.exitCode).toBe(0);
    expect(cell(result, 'AXE-001', 'android')).toMatchObject({
      status: 'not-applicable',
      tests: ['AXE_001_noViolations'],
    });
    expect(codes(result, 'warning')).toEqual(['unlisted-platform']);
  });

  test('test names in each platform style are found; an id preceded by a letter is not', () => {
    const result = check('styles', { activePlatforms: ['tv-web', 'android', 'ios'] });
    expect(result.exitCode).toBe(0);
    expect(result.problems).toEqual([]);
    expect(statuses(result)['VOTE-003']).toEqual({
      'tv-web': 'passed',
      android: 'passed',
      ios: 'passed',
    });
    expect(cell(result, 'VOTE-001', 'ios').tests).toEqual(['test_VOTE_001_aMemberVotesOnce']);
  });

  describe('iOS reports (phase 4C: JUnit written by tools/xcresult-to-junit)', () => {
    const all: Platform[] = ['tv-web', 'android', 'ios'];

    test('test_<ID>_… names, __a/__b variants, a failed [b], a test for an unlisted scenario and one without an id', () => {
      const result = check('ios-converted', { activePlatforms: all });
      expect(cell(result, 'VOTE-001', 'ios')).toMatchObject({
        status: 'passed',
        tests: ['test_VOTE_001_memberVotesOnceAndTheVoteIsCountedOnce'],
      });
      expect(cell(result, 'VOTE-003', 'ios')).toMatchObject({
        status: 'failed',
        detail: '[b] failed',
      });
      // The fixture repo's SYNC-003 lists tv-web and android only: an ios test for it is a warning.
      expect(cell(result, 'SYNC-003', 'ios')).toMatchObject({
        status: 'not-applicable',
        tests: ['test_SYNC_003_duplicatedEventAppearsOnceAndChangesTheScoreOnce'],
      });
      expect(codes(result, 'warning')).toEqual(['unlisted-platform']);
      // R11AccessibilityTests carries a risk id, not a scenario id: plan-check ignores it.
      expect(cell(result, 'AXE-001', 'ios').status).toBe('not-applicable');
      expect(cell(result, 'AXE-001', 'ios').tests).toEqual([]);
      expect(codes(result, 'error')).toEqual([]);
      // A failed scenario test fails its own CI job; plan-check reports it.
      expect(result.exitCode).toBe(0);
    });

    test('names with the parentheses xcresulttool prints lose their __a/__b suffix (why the converter strips them)', () => {
      const result = check('ios-parentheses', { activePlatforms: all });
      expect(cell(result, 'VOTE-001', 'ios').status).toBe('passed');
      expect(cell(result, 'VOTE-003', 'ios').status).toBe('missing');
      expect(codes(result, 'warning')).toContain('missing-variant-suffix');
      expect(result.exitCode).toBe(1);
    });

    test('ios active with no ios report folder fails (a job that never uploaded cannot look green)', () => {
      const result = check('all-green', { activePlatforms: all });
      expect(cell(result, 'VOTE-001', 'ios').status).toBe('missing');
      expect(result.exitCode).toBe(1);
    });
  });

  test('the platform comes from the report folder, not from the test name style', () => {
    // all-green has android-style names only under android/: with ios active, ios has no folder.
    const result = check('all-green', { activePlatforms: ['tv-web', 'ios'] });
    expect(cell(result, 'VOTE-001', 'ios').status).toBe('missing');
    expect(cell(result, 'VOTE-001', 'android').status).toBe('planned');
  });

  describe('quarantine', () => {
    test('a valid entry turns a failed P0 cell into quarantined, exit 0', () => {
      const result = check('failed', { quarantine: 'valid' });
      expect(cell(result, 'VOTE-001', 'tv-web')).toMatchObject({
        status: 'quarantined',
        detail: 'failed; owner tv-web-team, until 2027-01-31, https://example.invalid/issues/12',
      });
      expect(result.exitCode).toBe(0);
    });

    test('a quarantined P0 with no test at all is quarantined, not "missing": exit 0', () => {
      const result = check('p0-missing', { quarantine: 'android' });
      expect(cell(result, 'VOTE-001', 'android')).toMatchObject({
        status: 'quarantined',
        detail: 'missing; owner android-team, until 2027-01-31, https://example.invalid/issues/21',
        tests: [],
      });
      expect(codes(result, 'error')).toEqual([]);
      expect(result.exitCode).toBe(0);
    });

    test('an entry that expires today is still valid', () => {
      expect(check('failed', { quarantine: 'expires-today' }).exitCode).toBe(0);
    });

    test.each([
      ['expired', 'quarantine-expired'],
      ['no-owner', 'invalid-quarantine'],
      ['no-issue', 'invalid-quarantine'],
      ['bad-date', 'invalid-quarantine'],
      ['unknown-scenario', 'quarantine-unknown-scenario'],
      ['every-platform', 'p0-quarantined-everywhere'],
    ])('%s fails (%s)', (file, code) => {
      const result = check('all-green', { quarantine: file });
      expect(result.exitCode).toBe(1);
      expect(codes(result, 'error')).toContain(code);
    });

    test('an expired entry does not quarantine: the failure shows', () => {
      expect(cell(check('failed', { quarantine: 'expired' }), 'VOTE-001', 'tv-web').status).toBe(
        'failed',
      );
    });
  });

  describe('validate-only', () => {
    test('needs no reports: active cells are pending, inactive planned, unlisted not applicable', () => {
      const result = runPlanCheck({
        root: REPO,
        validateOnly: true,
        today: TODAY,
        reportsDir: path.join(FIXTURES, 'nowhere'),
      });
      expect(result.exitCode).toBe(0);
      expect(result.mode).toBe('validate-only');
      expect(result.problems).toEqual([]);
      expect(statuses(result)).toEqual({
        'AXE-001': { 'tv-web': 'pending', android: 'not-applicable', ios: 'not-applicable' },
        'SYNC-003': { 'tv-web': 'pending', android: 'pending', ios: 'not-applicable' },
        'VOTE-001': { 'tv-web': 'pending', android: 'pending', ios: 'planned' },
        'VOTE-003': { 'tv-web': 'pending', android: 'pending', ios: 'planned' },
      });
    });

    test('still checks the quarantine file', () => {
      const result = runPlanCheck({
        root: REPO,
        validateOnly: true,
        today: TODAY,
        quarantineFile: path.join(FIXTURES, 'quarantine', 'expired.yaml'),
      });
      expect(result.exitCode).toBe(1);
    });
  });

  describe('broken inputs', () => {
    test('an invalid scenario file fails and the scenario gets no row', () => {
      const result = runPlanCheck({
        root: REPO,
        validateOnly: true,
        today: TODAY,
        scenariosDir: path.join(FIXTURES, 'bad-scenarios'),
      });
      expect(result.exitCode).toBe(1);
      expect(result.rows.map((r) => r.id)).toEqual(['VOTE-001']);
      expect(result.problems).toContainEqual(
        expect.objectContaining({
          level: 'error',
          code: 'invalid-scenario',
          message: expect.stringContaining('SYNC-009.yaml: priority:'),
        }),
      );
    });

    test('a missing config file fails with its path', () => {
      const result = runPlanCheck({
        root: path.join(FIXTURES, 'nowhere'),
        validateOnly: true,
        today: TODAY,
      });
      expect(result.exitCode).toBe(1);
      expect(result.problems[0]?.message).toMatch(/plan-check\.config\.yaml/);
    });

    test('no scenario files at all fails', () => {
      const result = runPlanCheck({
        root: REPO,
        validateOnly: true,
        today: TODAY,
        scenariosDir: path.join(FIXTURES, 'nowhere'),
      });
      expect(result.exitCode).toBe(1);
      expect(codes(result, 'error')).toContain('no-scenarios');
    });
  });
});
