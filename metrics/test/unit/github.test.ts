import { GitHubClient, GitHubError } from '../../src/github';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: string | undefined;
}

type Reply = {
  status?: number;
  json?: unknown;
  text?: string;
  bytes?: Uint8Array;
  headers?: Record<string, string>;
};

/** A fake fetch: replies are matched by "METHOD url-suffix" in order; every call is recorded. */
function fakeFetch(routes: [string, Reply | Reply[]][]) {
  const calls: Call[] = [];
  const queues = new Map(routes.map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]));
  const fetch = (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? 'GET';
    calls.push({
      url,
      method,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: init.body ? JSON.parse(init.body as string) : undefined,
      redirect: init.redirect,
    });
    const key = [...queues.keys()].find((k) => {
      const [m, suffix] = k.split(' ');
      return m === method && url.endsWith(suffix!);
    });
    const queue = key ? queues.get(key)! : [];
    const reply =
      queue.length > 1
        ? queue.shift()!
        : (queue[0] ?? { status: 404, json: { message: 'Not Found' } });
    const body =
      reply.bytes ?? reply.text ?? (reply.json === undefined ? null : JSON.stringify(reply.json));
    return Promise.resolve(
      new Response(body as BodyInit | null, {
        status: reply.status ?? 200,
        headers: reply.headers,
      }),
    );
  };
  return { fetch, calls };
}

const waits: number[] = [];
const client = (fetch: ReturnType<typeof fakeFetch>['fetch'], budget = 100) =>
  new GitHubClient({
    token: 'test-token',
    repo: 'example/repo',
    fetch,
    budget,
    wait: (ms) => (waits.push(ms), Promise.resolve()),
  });

beforeEach(() => {
  waits.length = 0;
});

describe('requests', () => {
  test('the token, the API version and JSON headers go with every call', async () => {
    const { fetch, calls } = fakeFetch([
      ['GET /actions/runs/5', { json: { id: 5, run_attempt: 2 } }],
    ]);
    expect(await client(fetch).getRun(5)).toEqual({ id: 5, run_attempt: 2 });
    expect(calls[0]).toMatchObject({
      url: 'https://api.github.com/repos/example/repo/actions/runs/5',
      headers: {
        authorization: 'Bearer test-token',
        'x-github-api-version': '2022-11-28',
        accept: 'application/vnd.github+json',
      },
    });
  });

  test('pagination follows the Link header; jobs of one attempt', async () => {
    const next =
      'https://api.github.com/repos/example/repo/actions/runs/5/attempts/2/jobs?per_page=100&page=2';
    const { fetch, calls } = fakeFetch([
      [
        'GET /attempts/2/jobs?per_page=100',
        {
          json: { jobs: [{ id: 1 }] },
          headers: { link: `<${next}>; rel="next", <x>; rel="last"` },
        },
      ],
      ['GET &page=2', { json: { jobs: [{ id: 2 }] } }],
    ]);
    expect((await client(fetch).listJobs(5, 2)).map((j) => j.id)).toEqual([1, 2]);
    expect(calls).toHaveLength(2);
  });

  test('workflow runs since a day, artifacts, annotations of a failed job', async () => {
    const { fetch, calls } = fakeFetch([
      [
        'GET /actions/workflows/ci.yml/runs?per_page=100&status=completed&created=%3E%3D2026-09-22',
        { json: { workflow_runs: [{ id: 9 }] } },
      ],
      [
        'GET /actions/runs/9/artifacts?per_page=100',
        { json: { artifacts: [{ id: 3, name: 'junit-ios', expired: false }] } },
      ],
      [
        'GET /check-runs/44/annotations?per_page=100',
        {
          json: [
            { annotation_level: 'failure', message: 'The job was not acquired' },
            { annotation_level: 'notice', message: 'cache hit' },
          ],
        },
      ],
    ]);
    const gh = client(fetch);
    expect((await gh.listWorkflowRuns('ci.yml', '2026-09-22')).map((r) => r.id)).toEqual([9]);
    expect(await gh.listArtifacts(9)).toEqual([{ id: 3, name: 'junit-ios', expired: false }]);
    expect(await gh.annotations(44)).toEqual(['The job was not acquired']);
    expect(calls).toHaveLength(3);
  });

  test('the pull requests of a commit: number and head only, one page', async () => {
    const { fetch, calls } = fakeFetch([
      [
        'GET /commits/2574dd0/pulls?per_page=100',
        {
          json: [
            {
              number: 20,
              state: 'closed',
              title: 'Phase 7B',
              head: { ref: 'phase-7b-mobile-overlay-parity', sha: '2574dd0', label: 'x' },
              base: { ref: 'main', sha: 'b' },
            },
          ],
          headers: { link: '<https://api.github.com/next>; rel="next"' },
        },
      ],
    ]);
    expect(await client(fetch).pullRequestsForCommit('2574dd0')).toEqual([
      { number: 20, head: { ref: 'phase-7b-mobile-overlay-parity', sha: '2574dd0' } },
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/repos/example/repo/commits/2574dd0/pulls?per_page=100',
    ]);
  });

  test('a download follows the redirect itself, without sending the token to the storage host', async () => {
    const { fetch, calls } = fakeFetch([
      [
        'GET /actions/artifacts/3/zip',
        { status: 302, headers: { location: 'https://blob.example.test/a.zip?sig=x' } },
      ],
      ['GET /a.zip?sig=x', { bytes: new Uint8Array([80, 75]) }],
      [
        'GET /actions/jobs/44/logs',
        { status: 302, headers: { location: 'https://blob.example.test/log.txt' } },
      ],
      ['GET /log.txt', { text: 'line 1\nline 2' }],
    ]);
    const gh = client(fetch);
    expect(Array.from(await gh.downloadArtifact(3))).toEqual([80, 75]);
    expect(await gh.jobLog(44)).toBe('line 1\nline 2');
    expect(calls[0]?.redirect).toBe('manual');
    expect(calls[1]?.headers.authorization).toBeUndefined();
    expect(calls[3]?.headers.authorization).toBeUndefined();
  });

  test('a 502 is retried with a backoff; a 404 is not', async () => {
    const { fetch, calls } = fakeFetch([
      [
        'GET /actions/runs/5',
        [{ status: 502, text: 'bad gateway' }, { status: 503 }, { json: { id: 5 } }],
      ],
    ]);
    expect(await client(fetch).getRun(5)).toEqual({ id: 5 });
    expect(waits).toEqual([1000, 2000]);
    expect(calls).toHaveLength(3);
    const missing = fakeFetch([]);
    await expect(client(missing.fetch).getRun(6)).rejects.toThrow(
      new GitHubError(404, 'GET /actions/runs/6', 'Not Found'),
    );
    expect(missing.calls).toHaveLength(1);
  });

  test('a rate limit waits for Retry-After when it is short, and gives up when it is long', async () => {
    const short = fakeFetch([
      [
        'GET /actions/runs/5',
        [{ status: 429, headers: { 'retry-after': '3' } }, { json: { id: 5 } }],
      ],
    ]);
    expect(await client(short.fetch).getRun(5)).toEqual({ id: 5 });
    expect(waits).toEqual([3000]);
    const long = fakeFetch([
      [
        'GET /actions/runs/5',
        {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'retry-after': '1800' },
          json: { message: 'API rate limit exceeded' },
        },
      ],
    ]);
    await expect(client(long.fetch).getRun(5)).rejects.toThrow(/403/);
  });

  test('the request budget stops a long backfill before the rate limit does', async () => {
    const { fetch } = fakeFetch([
      ['GET /actions/runs/5', { json: { id: 5 }, headers: { 'x-ratelimit-remaining': '900' } }],
    ]);
    const gh = client(fetch, 2);
    await gh.getRun(5);
    await gh.getRun(5);
    expect(gh.requests).toBe(2);
    expect(gh.rateRemaining).toBe(900);
    await expect(gh.getRun(5)).rejects.toThrow(/request budget of 2 used up/);
  });
});

describe('issues (IssueApi)', () => {
  test('the label is created only when it is missing', async () => {
    const missing = fakeFetch([
      ['GET /labels/quality-alert', { status: 404, json: { message: 'Not Found' } }],
      ['POST /labels', { status: 201, json: {} }],
    ]);
    await client(missing.fetch).ensureLabel('quality-alert');
    expect(missing.calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(missing.calls[1]?.body).toMatchObject({ name: 'quality-alert', color: 'b60205' });
    const present = fakeFetch([['GET /labels/quality-alert', { json: { name: 'quality-alert' } }]]);
    await client(present.fetch).ensureLabel('quality-alert');
    expect(present.calls).toHaveLength(1);
  });

  test('list (pull requests left out), create, update, comment', async () => {
    const { fetch, calls } = fakeFetch([
      [
        'GET /issues?state=all&labels=quality-alert&per_page=100',
        {
          json: [
            {
              number: 1,
              title: 'a',
              body: 'b',
              state: 'open',
              labels: [{ name: 'quality-alert' }],
            },
            { number: 2, title: 'pr', body: null, state: 'open', labels: [], pull_request: {} },
          ],
        },
      ],
      [
        'POST /issues',
        {
          status: 201,
          json: {
            number: 3,
            title: 't',
            body: 'x',
            state: 'open',
            labels: [{ name: 'quality-alert' }],
          },
        },
      ],
      ['PATCH /issues/3', { json: {} }],
      ['POST /issues/3/comments', { status: 201, json: {} }],
    ]);
    const gh = client(fetch);
    expect(await gh.listIssues('quality-alert')).toEqual([
      { number: 1, title: 'a', body: 'b', state: 'open', labels: ['quality-alert'] },
    ]);
    expect(await gh.createIssue('t', 'x', ['quality-alert'])).toEqual({
      number: 3,
      title: 't',
      body: 'x',
      state: 'open',
      labels: ['quality-alert'],
    });
    await gh.updateIssue(3, { state: 'closed' });
    await gh.comment(3, 'cleared');
    expect(calls.slice(1).map((c) => [c.method, c.body])).toEqual([
      ['POST', { title: 't', body: 'x', labels: ['quality-alert'] }],
      ['PATCH', { state: 'closed' }],
      ['POST', { body: 'cleared' }],
    ]);
  });
});
