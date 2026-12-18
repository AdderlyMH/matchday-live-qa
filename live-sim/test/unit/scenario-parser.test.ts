import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  formatPath,
  loadScenarioFile,
  parseScenario,
  ScenarioError,
  ScenarioNotFoundError,
  scenarioFile,
} from '../../src/scenario/loader';
import { FULL_MATCH, VOTE_003 } from '../helpers/server';
import { shippedScenario, toYaml, validScenarioData } from '../helpers/fixtures';

type Data = ReturnType<typeof validScenarioData> & {
  timeline: Record<string, unknown>[];
  polls: Record<string, unknown>[];
};

function parseError(text: string, file = 'broken.yaml'): ScenarioError {
  try {
    parseScenario(text, file);
  } catch (error) {
    if (error instanceof ScenarioError) return error;
    throw error;
  }
  throw new Error('expected the scenario to be rejected');
}

function mutated(change: (data: Data) => void): string {
  const data = validScenarioData() as Data;
  change(data);
  return toYaml(data);
}

describe('scenario parser: valid files', () => {
  test('parses a minimal valid scenario and fills defaults for payload-less events', () => {
    const scenario = parseScenario(toYaml(validScenarioData()), 'unit.yaml');
    expect(scenario.timeline[0]).toEqual({ at: 0, type: 'ad_break_end', payload: {} });
    expect(scenario.timeline[1]).toEqual({
      at: 0,
      type: 'poll_open',
      payload: { poll_id: 'poll-1' },
    });
  });

  test('defaults polls, flags and initial when they are left out', () => {
    const scenario = parseScenario(
      mutated((d) => {
        delete (d as Record<string, unknown>).polls;
        delete (d as Record<string, unknown>).flags;
        delete (d as Record<string, unknown>).initial;
        d.timeline = [{ at: 0, type: 'match_start' }];
      }),
      'unit.yaml',
    );
    expect(scenario.polls).toEqual([]);
    expect(scenario.flags).toEqual({});
    expect(scenario.initial).toEqual({});
  });

  test('R-01: the shipped ad-break scenario has the ad break playing since t-30000ms, then ad_break_end and poll_open at t+0ms, and poll_close at t+30000ms', () => {
    const scenario = shippedScenario(VOTE_003);
    expect(scenario.initial.ad_break).toEqual({ active: true, started_at_ms: -30000 });
    expect(scenario.timeline.map((e) => [e.at, e.type])).toEqual([
      [0, 'ad_break_end'],
      [0, 'poll_open'],
      [30000, 'poll_close'],
    ]);
    expect(scenario.polls[0]?.options.map((o) => o.id)).toEqual([
      'option-a',
      'option-b',
      'option-c',
    ]);
    expect(scenario.flags).toEqual({ 'polls.enabled': true, 'overlay.v2': false });
  });

  test('the full match demo has kick-off, two goals, an ad break with a poll, half time, second half and full time', () => {
    const types = shippedScenario(FULL_MATCH).timeline.map((e) => e.type);
    expect(types.filter((t) => t === 'goal')).toHaveLength(2);
    for (const type of [
      'match_start',
      'half_time',
      'ad_break_start',
      'ad_break_end',
      'poll_open',
      'poll_close',
      'match_resume',
      'match_end',
    ]) {
      expect(types).toContain(type);
    }
  });

  test('accepts a scenario name with or without the .yaml extension', () => {
    expect(scenarioFile('dir', 'x-1')).toBe(path.join('dir', 'x-1.yaml'));
    expect(scenarioFile('dir', 'x-1.yml')).toBe(path.join('dir', 'x-1.yml'));
  });
});

describe('scenario parser: each kind of invalid file gives a precise error', () => {
  const cases: [string, string, string, RegExp][] = [
    ['YAML syntax error', 'name: [unclosed\n', '(yaml)', /line \d+, column \d+/],
    ['duplicate YAML key', 'name: a\nname: b\n', '(yaml)', /unique/i],
    [
      'missing required field',
      mutated((d) => delete (d as Record<string, unknown>).name),
      'name',
      /expected string/i,
    ],
    ['unknown top-level field', mutated((d) => Object.assign(d, { extra: 1 })), '(root)', /extra/],
    [
      'unknown event type',
      mutated((d) => (d.timeline[0]!.type = 'penalty')),
      'timeline[0].type',
      /type must be one of: match_start, goal/,
    ],
    ['negative time', mutated((d) => (d.timeline[0]!.at = -1)), 'timeline[0].at', />=0/],
    ['fractional time', mutated((d) => (d.timeline[0]!.at = 1.5)), 'timeline[0].at', /int/i],
    [
      'timeline out of time order',
      mutated((d) => {
        d.timeline[1]!.at = 5;
        d.timeline[2]!.at = 0;
      }),
      'timeline[2].at',
      /time order: 0 comes after 5/,
    ],
    [
      'poll_open without payload',
      mutated((d) => delete d.timeline[1]!.payload),
      'timeline[1].payload',
      /expected object/i,
    ],
    [
      'poll_open for a poll that is not declared',
      mutated((d) => (d.timeline[1]!.payload = { poll_id: 'poll-9' })),
      'timeline[1].payload.poll_id',
      /unknown poll poll-9/,
    ],
    [
      'goal for a team that is neither home nor away',
      mutated((d) => d.timeline.push({ at: 40000, type: 'goal', payload: { team: 'visitors' } })),
      'timeline[3].payload.team',
      /home.*away/,
    ],
    [
      'unexpected payload field',
      mutated((d) => (d.timeline[0]!.payload = { reason: 'x' })),
      'timeline[0].payload',
      /reason/,
    ],
    [
      'flag_change for an undeclared flag',
      mutated((d) =>
        d.timeline.push({
          at: 40000,
          type: 'flag_change',
          payload: { name: 'overlay.v2', enabled: true },
        }),
      ),
      'timeline[3].payload.name',
      /unknown flag overlay.v2/,
    ],
    [
      'badly named flag',
      mutated((d) => (d.flags = { 'Polls.Enabled': true })),
      'flags["Polls.Enabled"]',
      /dotted lowercase/,
    ],
    [
      'same team on both sides',
      mutated((d) => ((d.teams as { away: { id: string } }).away.id = 'lumen-bay')),
      'teams.away.id',
      /must differ/,
    ],
    [
      'duplicate poll id',
      mutated((d) => d.polls.push({ ...d.polls[0] })),
      'polls[1].id',
      /duplicate poll id poll-1/,
    ],
    [
      'duplicate option id',
      mutated(
        (d) =>
          (d.polls[0]!.options = [
            { id: 'option-a', label: 'A' },
            { id: 'option-a', label: 'B' },
          ]),
      ),
      'polls[0].options[1].id',
      /duplicate option id option-a/,
    ],
    [
      'initial ad break that starts after t+0',
      mutated((d) => (d.initial = { ad_break: { active: true, started_at_ms: 500 } })),
      'initial.ad_break.started_at_ms',
      /<=0/,
    ],
    ['empty timeline', mutated((d) => (d.timeline = [])), 'timeline', />=1/],
  ];

  test.each(cases)('%s', (_kind, text, expectedPath, expectedMessage) => {
    const error = parseError(text);
    const issue = error.issues.find((i) => i.path === expectedPath);
    expect(issue).toBeDefined();
    expect(issue?.message).toMatch(expectedMessage);
  });

  test('the error message names the file and the path to every bad field', () => {
    const error = parseError(
      mutated((d) => {
        d.timeline[0]!.at = -1;
        d.timeline[1]!.payload = { poll_id: 'poll-9' };
      }),
      'my-scenario.yaml',
    );
    expect(error.file).toBe('my-scenario.yaml');
    expect(error.message).toContain('Invalid scenario my-scenario.yaml');
    expect(error.message).toContain('timeline[0].at');
    expect(error.message).toContain('timeline[1].payload.poll_id');
  });
});

describe('scenario files on disk', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'live-sim-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('reports the file name of an invalid file', () => {
    writeFileSync(path.join(dir, 'bad.yaml'), 'name: bad\n');
    expect(() => loadScenarioFile(dir, 'bad')).toThrow(/Invalid scenario bad\.yaml/);
  });

  test('a missing file is ScenarioNotFoundError', () => {
    expect(() => loadScenarioFile(dir, 'missing')).toThrow(ScenarioNotFoundError);
  });

  test.each(['../secrets', 'a/b', 'UPPER', 'x.json', ''])(
    'a name that is not a plain scenario file name (%j) is not found, so it cannot leave the folder',
    (name) => {
      expect(() => loadScenarioFile(dir, name)).toThrow(ScenarioNotFoundError);
    },
  );

  test('other read errors are passed on', () => {
    // A folder named like a scenario file cannot be read as a file (EISDIR).
    mkdirSync(path.join(dir, 'folder.yaml'));
    expect(() => loadScenarioFile(dir, 'folder')).toThrow(/EISDIR|illegal operation/);
  });
});

describe('formatPath', () => {
  test.each([
    [[], '(root)'],
    [['name'], 'name'],
    [['timeline', 2, 'payload', 'poll_id'], 'timeline[2].payload.poll_id'],
    [['flags', 'polls.enabled'], 'flags["polls.enabled"]'],
  ] as [PropertyKey[], string][])('%j -> %s', (segments, expected) => {
    expect(formatPath(segments)).toBe(expected);
  });
});
