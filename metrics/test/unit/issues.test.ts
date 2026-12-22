import type { AlertResult } from '../../src/alerts';
import type { Issue, IssueApi } from '../../src/issues';
import { ALERT_LABEL, issueBody, markerOf, planIssues, syncIssues } from '../../src/issues';

/** An in-memory issues API that records every call. */
class FakeIssues implements IssueApi {
  calls: string[] = [];
  labels = new Set<string>();
  constructor(public issues: Issue[] = []) {}
  ensureLabel(name: string): Promise<void> {
    this.calls.push(`label ${name}`);
    this.labels.add(name);
    return Promise.resolve();
  }
  listIssues(label: string): Promise<Issue[]> {
    this.calls.push(`list ${label}`);
    return Promise.resolve(
      this.issues.filter((i) => i.labels.includes(label)).map((i) => ({ ...i })),
    );
  }
  createIssue(title: string, body: string, labels: string[]): Promise<Issue> {
    const issue: Issue = { number: 100 + this.issues.length, title, body, state: 'open', labels };
    this.issues.push(issue);
    this.calls.push(`create #${issue.number} ${title}`);
    return Promise.resolve(issue);
  }
  updateIssue(number: number, patch: { body?: string; state?: 'open' | 'closed' }): Promise<void> {
    const issue = this.issues.find((i) => i.number === number)!;
    Object.assign(issue, patch);
    this.calls.push(
      `update #${number}${patch.state ? ` ${patch.state}` : ''}${patch.body ? ' body' : ''}`,
    );
    return Promise.resolve();
  }
  comment(number: number, body: string): Promise<void> {
    this.calls.push(`comment #${number} ${body.split('\n')[0]}`);
    return Promise.resolve();
  }
}

function result(
  name: string,
  status: AlertResult['status'],
  partial: Partial<AlertResult> = {},
): AlertResult {
  return {
    name,
    metric: 'main_pass_rate',
    severity: 'high',
    description: 'Share of main CI runs whose first attempt had no failed job.',
    window: { runs: 20 },
    op: '<',
    threshold: 0.95,
    value: status === 'firing' ? 0.9 : 1,
    samples: 20,
    status,
    firing: status === 'firing',
    details: status === 'firing' ? ['2 of the last 20 main runs had a failed job: runs 5, 17'] : [],
    ...partial,
  };
}

const options = {
  now: new Date('2026-12-21T12:00:00Z'),
  dashboardUrl: 'https://example.test/dash/',
  runUrl: 'https://example.test/run/1',
};

describe('one issue per alert, labelled quality-alert', () => {
  test('a new alert opens an issue (and makes sure the label exists)', async () => {
    const api = new FakeIssues();
    const actions = await syncIssues([result('main-pass-rate', 'firing')], api, options);
    expect(actions).toEqual([
      { alert: 'main-pass-rate', action: 'create', issue: 100, reason: 'firing, no issue yet' },
    ]);
    expect(api.calls).toEqual([
      `label ${ALERT_LABEL}`,
      `list ${ALERT_LABEL}`,
      'create #100 Quality alert: main-pass-rate',
    ]);
    expect(markerOf(api.issues[0]!.body)).toBe('main-pass-rate');
  });

  test('still firing: the open issue is updated, not duplicated, and not commented on', async () => {
    const api = new FakeIssues();
    await syncIssues([result('main-pass-rate', 'firing')], api, options);
    api.calls = [];
    const actions = await syncIssues(
      [result('main-pass-rate', 'firing', { value: 0.85 })],
      api,
      options,
    );
    expect(actions).toEqual([
      { alert: 'main-pass-rate', action: 'update', issue: 100, reason: 'still firing' },
    ]);
    expect(api.calls).toEqual([`label ${ALERT_LABEL}`, `list ${ALERT_LABEL}`, 'update #100 body']);
    expect(api.issues).toHaveLength(1);
  });

  test('the same body again: no write at all', async () => {
    const api = new FakeIssues();
    await syncIssues([result('main-pass-rate', 'firing')], api, options);
    api.calls = [];
    expect(await syncIssues([result('main-pass-rate', 'firing')], api, options)).toEqual([
      {
        alert: 'main-pass-rate',
        action: 'none',
        issue: 100,
        reason: 'still firing, nothing changed',
      },
    ]);
    expect(api.calls.filter((c) => !c.startsWith('label') && !c.startsWith('list'))).toEqual([]);
  });

  test('cleared: a comment, then the issue is closed', async () => {
    const api = new FakeIssues();
    await syncIssues([result('main-pass-rate', 'firing')], api, options);
    api.calls = [];
    const actions = await syncIssues([result('main-pass-rate', 'ok')], api, options);
    expect(actions).toEqual([
      { alert: 'main-pass-rate', action: 'close', issue: 100, reason: 'cleared' },
    ]);
    expect(api.calls.slice(2)).toEqual([
      'comment #100 Cleared on 2026-12-21: main_pass_rate is 1 (fires when < 0.95).',
      'update #100 closed',
    ]);
  });

  test('recurs: the closed issue is reopened with a comment (deduped by the marker, even if renamed)', async () => {
    const api = new FakeIssues();
    await syncIssues([result('main-pass-rate', 'firing')], api, options);
    await syncIssues([result('main-pass-rate', 'ok')], api, options);
    api.issues[0]!.title = 'renamed by a human';
    api.calls = [];
    const actions = await syncIssues([result('main-pass-rate', 'firing')], api, options);
    expect(actions).toEqual([
      {
        alert: 'main-pass-rate',
        action: 'reopen',
        issue: 100,
        reason: 'fired again after it cleared',
      },
    ]);
    expect(api.calls.slice(2)).toEqual([
      'update #100 open body',
      'comment #100 Fired again on 2026-12-21: main_pass_rate is 0.9 (fires when < 0.95).',
    ]);
  });

  test('not enough data leaves an open issue alone; ok with no issue does nothing', async () => {
    const api = new FakeIssues([
      {
        number: 7,
        title: 'Quality alert: test-flake-rate',
        body: '<!-- quality-alert:test-flake-rate -->',
        state: 'open',
        labels: [ALERT_LABEL],
      },
    ]);
    const actions = await syncIssues(
      [result('test-flake-rate', 'insufficient'), result('main-pass-rate', 'ok')],
      api,
      options,
    );
    expect(actions).toEqual([
      { alert: 'test-flake-rate', action: 'none', issue: 7, reason: 'not enough data to decide' },
      { alert: 'main-pass-rate', action: 'none', issue: null, reason: 'ok' },
    ]);
  });

  test('the newest issue wins when there are two for one alert', () => {
    const issues: Issue[] = [
      {
        number: 3,
        title: 'a',
        body: '<!-- quality-alert:x -->',
        state: 'closed',
        labels: [ALERT_LABEL],
      },
      {
        number: 9,
        title: 'b',
        body: '<!-- quality-alert:x -->',
        state: 'open',
        labels: [ALERT_LABEL],
      },
    ];
    expect(planIssues([result('x', 'firing')], issues, options)[0]).toMatchObject({
      action: 'update',
      issue: 9,
    });
  });
});

describe('issue body', () => {
  test('names the rule, the value, the window, the offenders (in code spans, so no mention or markup gets through)', () => {
    const body = issueBody(
      result('test-flake-rate', 'firing', {
        metric: 'test_flake_rate_max',
        op: '>',
        threshold: 0.05,
        value: 0.0667,
        window: { runs: 30 },
        details: ['ios `test_X` by @someone: 2 of 30 runs'],
      }),
      options,
    );
    expect(body).toContain('<!-- quality-alert:test-flake-rate -->');
    expect(body).toContain(
      '**test_flake_rate_max** is **0.0667**, fires when `> 0.05` (window: last 30 runs, 20 samples).',
    );
    expect(body).toContain('- `ios test_X by @someone: 2 of 30 runs`');
    expect(body).toContain('https://example.test/dash/');
    expect(body).toContain('https://example.test/run/1');
    expect(body).toContain('metrics/alerts.yaml');
  });
});
