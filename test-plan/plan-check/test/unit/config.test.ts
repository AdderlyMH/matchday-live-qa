import { checkQuarantine, parseConfig, parseQuarantine } from '../../src/config';
import type { Scenario } from '../../src/types';

const scenario = (
  id: string,
  platforms: Scenario['platforms'],
  priority: Scenario['priority'] = 'P0',
) =>
  ({
    id,
    priority,
    platforms,
    title: id,
    risks: [],
    orderBoth: false,
    file: `${id}.yaml`,
  }) as Scenario;

describe('parseConfig', () => {
  test('reads active platforms and the reports folder', () => {
    expect(
      parseConfig('active_platforms: [tv-web]\nreports_dir: reports/junit\n', 'c.yaml'),
    ).toEqual({
      config: { active_platforms: ['tv-web'], reports_dir: 'reports/junit' },
      problems: [],
    });
  });

  test.each([
    [
      'an unknown platform',
      'active_platforms: [web]\nreports_dir: r\n',
      'c.yaml: active_platforms[0]:',
    ],
    ['no active platform', 'active_platforms: []\nreports_dir: r\n', 'c.yaml: active_platforms:'],
    [
      'a platform twice',
      'active_platforms: [ios, ios]\nreports_dir: r\n',
      'c.yaml: active_platforms: ios is listed twice',
    ],
    ['no reports_dir', 'active_platforms: [ios]\n', 'c.yaml: reports_dir:'],
    [
      'an unknown field',
      'active_platforms: [ios]\nreports_dir: r\nplatfrom: x\n',
      'c.yaml: (root):',
    ],
    ['bad YAML', 'active_platforms: [ios\n', 'c.yaml: not valid YAML'],
  ])('%s is an error', (_case, text, message) => {
    const { config, problems } = parseConfig(text, 'c.yaml');
    expect(config).toBeNull();
    expect(problems.map((p) => p.message).join('\n')).toContain(message);
    expect(problems.every((p) => p.level === 'error')).toBe(true);
  });
});

describe('parseQuarantine', () => {
  test('an empty file, a comment-only file or [] is an empty list', () => {
    for (const text of ['', '# only a comment\n', '[]\n']) {
      expect(parseQuarantine(text, 'q.yaml')).toEqual({ entries: [], problems: [] });
    }
  });

  test('reads entries; dates may be written plain (YAML reads them as dates) or quoted', () => {
    const text =
      '- { scenario: VOTE-001, platform: tv-web, owner: a, expires: 2027-01-31, issue: "#12" }\n' +
      "- { scenario: SYNC-001, platform: ios, owner: b, expires: '2027-02-01', issue: '#13' }\n";
    expect(parseQuarantine(text, 'q.yaml')).toEqual({
      entries: [
        {
          scenario: 'VOTE-001',
          platform: 'tv-web',
          owner: 'a',
          expires: '2027-01-31',
          issue: '#12',
        },
        { scenario: 'SYNC-001', platform: 'ios', owner: 'b', expires: '2027-02-01', issue: '#13' },
      ],
      problems: [],
    });
  });

  test.each([
    [
      'no owner',
      '- { scenario: VOTE-001, platform: tv-web, expires: 2027-01-31, issue: "#1" }',
      'q.yaml: [0].owner: every quarantine entry needs an owner',
    ],
    [
      'a blank owner',
      '- { scenario: VOTE-001, platform: tv-web, owner: " ", expires: 2027-01-31, issue: "#1" }',
      'q.yaml: [0].owner: every quarantine entry needs an owner',
    ],
    [
      'no issue',
      '- { scenario: VOTE-001, platform: tv-web, owner: a, expires: 2027-01-31 }',
      'q.yaml: [0].issue: every quarantine entry needs an issue',
    ],
    [
      'no expiry',
      '- { scenario: VOTE-001, platform: tv-web, owner: a, issue: "#1" }',
      'q.yaml: [0].expires: every quarantine entry needs an expiry date (YYYY-MM-DD)',
    ],
    [
      'a date in another format',
      '- { scenario: VOTE-001, platform: tv-web, owner: a, expires: 31/01/2027, issue: "#1" }',
      'q.yaml: [0].expires: every quarantine entry needs an expiry date (YYYY-MM-DD)',
    ],
    [
      'an impossible date',
      '- { scenario: VOTE-001, platform: tv-web, owner: a, expires: "2027-02-30", issue: "#1" }',
      'q.yaml: [0].expires: every quarantine entry needs an expiry date (YYYY-MM-DD)',
    ],
    [
      'an unknown platform',
      '- { scenario: VOTE-001, platform: web, owner: a, expires: 2027-01-31, issue: "#1" }',
      'q.yaml: [0].platform:',
    ],
    ['not a list', 'scenario: VOTE-001\n', 'q.yaml: (root):'],
    ['bad YAML', '- [\n', 'q.yaml: not valid YAML'],
  ])('%s is an error naming the entry and field', (_case, text, message) => {
    const { problems } = parseQuarantine(text, 'q.yaml');
    expect(problems.map((p) => p.message).join('\n')).toContain(message);
  });

  test('a bad entry does not hide the good ones', () => {
    const text =
      '- { scenario: VOTE-001, platform: tv-web, expires: 2027-01-31, issue: "#1" }\n' +
      '- { scenario: SYNC-001, platform: ios, owner: b, expires: 2027-02-01, issue: "#2" }\n';
    const { entries, problems } = parseQuarantine(text, 'q.yaml');
    expect(entries.map((e) => e.scenario)).toEqual(['SYNC-001']);
    expect(problems).toHaveLength(1);
  });
});

describe('checkQuarantine', () => {
  const scenarios = [
    scenario('VOTE-001', ['tv-web', 'android']),
    scenario('SYNC-003', ['tv-web'], 'P1'),
  ];
  const entry = {
    scenario: 'VOTE-001',
    platform: 'tv-web' as const,
    owner: 'a',
    expires: '2027-01-31',
    issue: '#1',
  };

  test('a valid entry is active', () => {
    expect(checkQuarantine([entry], scenarios, '2026-12-14', 'q.yaml')).toEqual({
      active: [entry],
      problems: [],
    });
  });

  test('an entry is valid through its expiry day and expired the day after', () => {
    expect(checkQuarantine([entry], scenarios, '2027-01-31', 'q.yaml').active).toEqual([entry]);
    const { active, problems } = checkQuarantine([entry], scenarios, '2027-02-01', 'q.yaml');
    expect(active).toEqual([]);
    expect(problems).toEqual([
      {
        level: 'error',
        code: 'quarantine-expired',
        file: 'q.yaml',
        message:
          'q.yaml: [0]: quarantine of VOTE-001 on tv-web expired on 2027-01-31 (owner a, issue #1)',
      },
    ]);
  });

  test('an unknown scenario is an error', () => {
    const { active, problems } = checkQuarantine(
      [{ ...entry, scenario: 'VOTE-099' }],
      scenarios,
      '2026-12-14',
      'q.yaml',
    );
    expect(active).toEqual([]);
    expect(problems.map((p) => [p.level, p.code])).toEqual([
      ['error', 'quarantine-unknown-scenario'],
    ]);
  });

  test('a platform the scenario does not list is a warning', () => {
    const { active, problems } = checkQuarantine(
      [{ ...entry, platform: 'ios' }],
      scenarios,
      '2026-12-14',
      'q.yaml',
    );
    expect(active).toHaveLength(1);
    expect(problems.map((p) => [p.level, p.code])).toEqual([
      ['warning', 'quarantine-unlisted-platform'],
    ]);
  });

  test('a P0 quarantined on every platform it lists is an error; a P1 is not', () => {
    const all = [
      entry,
      { ...entry, platform: 'android' as const },
      { ...entry, scenario: 'SYNC-003' },
    ];
    const { problems } = checkQuarantine(all, scenarios, '2026-12-14', 'q.yaml');
    expect(problems).toEqual([
      {
        level: 'error',
        code: 'p0-quarantined-everywhere',
        file: 'q.yaml',
        message:
          'q.yaml: P0 scenario VOTE-001 is quarantined on every platform it lists (tv-web, android)',
      },
    ]);
  });
});
