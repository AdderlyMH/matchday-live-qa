import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deps } from '../../src/commands';
import { parseArgs, runCommand } from '../../src/commands';
import type { Issue, IssueApi } from '../../src/issues';
import { writeRecord } from '../../src/history';
import { chaos, ci, job, JOB } from '../support/build';
import { FakeActions } from '../support/fake-actions';

const repoRoot = join(__dirname, '..', '..', '..');
let dir: string;
let lines: string[];
let api: FakeActions & IssueApi & { issueCalls: string[] };

function fakeApi(): FakeActions & IssueApi & { issueCalls: string[] } {
  const actions = new FakeActions() as FakeActions & IssueApi & { issueCalls: string[] };
  const issues: Issue[] = [];
  actions.issueCalls = [];
  actions.ensureLabel = (name) => (actions.issueCalls.push(`label ${name}`), Promise.resolve());
  actions.listIssues = () => Promise.resolve(issues);
  actions.createIssue = (title, body, labels) => {
    const issue = { number: issues.length + 1, title, body, labels, state: 'open' as const };
    issues.push(issue);
    actions.issueCalls.push(`create ${title}`);
    return Promise.resolve(issue);
  };
  actions.updateIssue = (n) => (actions.issueCalls.push(`update ${n}`), Promise.resolve());
  actions.comment = (n) => (actions.issueCalls.push(`comment ${n}`), Promise.resolve());
  return actions;
}

function deps(env: Record<string, string | undefined> = {}): Deps {
  return {
    env,
    now: new Date('2026-12-21T12:00:00Z'),
    out: (l) => lines.push(l),
    repoRoot,
    makeApi: () => api,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'metrics-cli-'));
  lines = [];
  api = fakeApi();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('parseArgs', () => {
  expect(parseArgs(['site', '--data', 'x', '--dry-run'])).toEqual({
    command: 'site',
    args: { data: 'x', 'dry-run': true },
  });
  expect(parseArgs([])).toEqual({ command: 'help', args: {} });
  expect(() => parseArgs(['site', 'x'])).toThrow(/unexpected argument x/);
});

test('help and an unknown command', async () => {
  expect(await runCommand(['help'], deps())).toBe(0);
  expect(await runCommand(['nope'], deps())).toBe(2);
  expect(lines[0]).toMatch(/^usage:/);
});

describe('record: never fails the run', () => {
  test('writes the record and a job summary', async () => {
    api.runs['ci.yml'] = [
      {
        id: 10,
        run_attempt: 1,
        head_sha: 's',
        head_branch: 'main',
        event: 'push',
        status: 'in_progress',
        conclusion: null,
        created_at: '2026-12-21T10:00:00Z',
        pull_requests: [],
      },
    ];
    api.jobs.set('10/1', [
      {
        id: 1,
        name: JOB.node,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-21T10:00:00Z',
        completed_at: '2026-12-21T10:05:00Z',
        run_attempt: 1,
        steps: [],
      },
    ]);
    const summary = join(dir, 'summary.md');
    const out = join(dir, 'out', 'record.json');
    const code = await runCommand(
      ['record', '--out', out, '--junit-root', join(dir, 'junit')],
      deps({
        GITHUB_RUN_ID: '10',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_TOKEN: 't',
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_STEP_SUMMARY: summary,
      }),
    );
    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({
      run_id: 10,
      jobs: [{ name: JOB.node }],
    });
    expect(readFileSync(summary, 'utf8')).toContain(
      'Run 10 attempt 1: 1 jobs, 0 scenario test results',
    );
  });

  test('missing environment: exit 0, no file, the problem in the summary', async () => {
    const summary = join(dir, 'summary.md');
    expect(
      await runCommand(
        ['record', '--out', join(dir, 'r.json')],
        deps({ GITHUB_STEP_SUMMARY: summary }),
      ),
    ).toBe(0);
    expect(existsSync(join(dir, 'r.json'))).toBe(false);
    expect(readFileSync(summary, 'utf8')).toContain('needs --out and GITHUB_RUN_ID');
  });

  test('an API that fails: exit 0, a record with the problem', async () => {
    api.failOn = 'attempt';
    const out = join(dir, 'r.json');
    expect(
      await runCommand(
        ['record', '--out', out],
        deps({ GITHUB_RUN_ID: '10', GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r' }),
      ),
    ).toBe(0);
    expect((JSON.parse(readFileSync(out, 'utf8')) as { problems: string[] }).problems).toEqual([
      expect.stringMatching(/^run meta: GitHub API/),
    ]);
  });

  test('record-chaos', async () => {
    api.runs['chaos.yml'] = [
      {
        id: 70,
        run_attempt: 1,
        head_sha: 's',
        head_branch: 'main',
        event: 'schedule',
        status: 'in_progress',
        conclusion: null,
        created_at: '2026-12-21T03:37:00Z',
        pull_requests: [],
      },
    ];
    const out = join(dir, 'c.json');
    expect(
      await runCommand(
        [
          'record-chaos',
          '--out',
          out,
          '--summary',
          join(repoRoot, 'metrics', 'test', 'fixtures', 'chaos-summary.json'),
        ],
        deps({
          GITHUB_RUN_ID: '70',
          GITHUB_TOKEN: 't',
          GITHUB_REPOSITORY: 'o/r',
          JOB_STATUS: 'success',
        }),
      ),
    ).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({
      kind: 'chaos',
      ch003_p95_ms: 2310,
      job_conclusion: 'success',
    });
  });
});

describe('collect', () => {
  test('fetches, rolls up every day (the one about to be pruned too), prunes, writes meta.json, reports', async () => {
    api.runs['ci.yml'] = [
      {
        id: 11,
        run_attempt: 1,
        head_sha: 's',
        head_branch: 'main',
        event: 'push',
        status: 'completed',
        conclusion: 'success',
        created_at: '2026-12-20T10:00:00Z',
        pull_requests: [],
      },
    ];
    api.jobs.set('11/1', [
      {
        id: 1,
        name: JOB.node,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-20T10:00:00Z',
        completed_at: '2026-12-20T10:05:00Z',
        run_attempt: 1,
        steps: [],
      },
    ]);
    writeRecord(dir, ci({ run_id: 1, created_at: '2026-08-01T10:00:00Z' }));
    const summary = join(dir, 'summary.md');
    expect(
      await runCommand(
        ['collect', '--data', dir],
        deps({ GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_STEP_SUMMARY: summary }),
      ),
    ).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))).toMatchObject({
      ci_records: 1,
      chaos_records: 0,
      rollups: 2,
    });
    expect(existsSync(join(dir, 'rollups', '2026-12-20.json'))).toBe(true);
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toMatch(/^# metrics-data\n/);
    expect(readFileSync(summary, 'utf8')).toContain('Attempts rebuilt from the API: 1');
    expect(lines.join('\n')).toContain('1 folders or files pruned');
  });

  test('a partial backfill says to run again; no token is an error', async () => {
    api.runs['ci.yml'] = [
      {
        id: 11,
        run_attempt: 1,
        head_sha: 's',
        head_branch: 'main',
        event: 'push',
        status: 'completed',
        conclusion: 'success',
        created_at: '2026-12-20T10:00:00Z',
        pull_requests: [],
      },
    ];
    api.failOn = 'artifacts';
    expect(
      await runCommand(
        ['collect', '--data', dir, '--backfill'],
        deps({ GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r' }),
      ),
    ).toBe(0);
    expect(lines.join('\n')).toContain('Stopped early');
    expect(await runCommand(['collect', '--data', dir], deps())).toBe(2);
  });
});

describe('site and alerts', () => {
  test('site from a history folder', async () => {
    writeRecord(dir, ci({ run_id: 1, created_at: '2026-12-20T10:00:00Z', jobs: [job(JOB.node)] }));
    writeRecord(dir, chaos({ created_at: '2026-12-20T03:37:00Z' }));
    const out = join(dir, 'site');
    expect(
      await runCommand(
        ['site', '--data', dir, '--out', out],
        deps({ GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r' }),
      ),
    ).toBe(0);
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    expect(html).toContain('https://github.com/o/r/blob/main/docs/metrics.md');
    expect(html).not.toContain('DEMO DATA');
    expect(
      (
        JSON.parse(readFileSync(join(out, 'dashboard.json'), 'utf8')) as {
          data: { ci_records: number };
        }
      ).data.ci_records,
    ).toBe(1);
  });

  test('demo data without --data locally, refused in GitHub Actions', async () => {
    const out = join(dir, 'site');
    expect(
      await runCommand(['site', '--out', out, '--repo-url', 'https://example.test/r'], deps()),
    ).toBe(0);
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('DEMO DATA');
    await expect(
      runCommand(['site', '--out', out], deps({ GITHUB_ACTIONS: 'true' })),
    ).rejects.toThrow(/--data is required/);
  });

  test('alerts --dry-run prints values and the plan, and calls nothing', async () => {
    const json = join(dir, 'alerts.json');
    expect(await runCommand(['alerts', '--dry-run', '--json', json], deps())).toBe(0);
    const out = lines.join('\n');
    expect(out).toMatch(/FIRING\s+chaos-nightly: chaos_consecutive_failures = 2/);
    expect(out).toContain('DRY RUN: GitHub is not called');
    expect(out).toMatch(/create\s+chaos-nightly: firing, no issue yet/);
    expect(api.issueCalls).toEqual([]);
    expect(api.requests).toBe(0);
    expect(JSON.parse(readFileSync(json, 'utf8'))).toHaveLength(6);
  });

  test('alerts for real: issues through the API, the table in the summary', async () => {
    mkdirSync(join(dir, 'h'));
    for (let d = 1; d <= 3; d++)
      writeRecord(
        join(dir, 'h'),
        chaos({ run_id: d, created_at: `2026-12-${10 + d}T03:37:00Z`, job_conclusion: 'failure' }),
      );
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, '');
    expect(
      await runCommand(
        ['alerts', '--data', join(dir, 'h')],
        deps({
          GITHUB_TOKEN: 't',
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_RUN_ID: '5',
          GITHUB_STEP_SUMMARY: summary,
        }),
      ),
    ).toBe(0);
    expect(api.issueCalls).toEqual(['label quality-alert', 'create Quality alert: chaos-nightly']);
    expect(readFileSync(summary, 'utf8')).toContain(
      '| chaos-nightly | firing | create #1 (firing, no issue yet) |',
    );
    expect(await runCommand(['alerts', '--data', join(dir, 'h')], deps())).toBe(2);
  });
});
