/**
 * The thin GitHub REST adapter: global fetch, the workflow token
 * (GITHUB_TOKEN), no dependency. Everything above it (records, backfill,
 * issues) is tested against fakes of this class's methods; this class is
 * tested against a fake fetch (test/unit/github.test.ts).
 */
import type { Issue, IssueApi } from './issues';
import type { ApiJob } from './record';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface GitHubOptions {
  token: string;
  /** owner/name */
  repo: string;
  apiUrl?: string;
  fetch?: FetchLike;
  /** How to wait between retries (tests pass a fake). */
  wait?: (ms: number) => Promise<void>;
  /** Most requests this client may make (GITHUB_TOKEN: 1,000 per hour per repository). */
  budget?: number;
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    readonly what: string,
    detail: string,
  ) {
    super(`GitHub API ${status} on ${what}: ${detail}`);
    this.name = 'GitHubError';
  }
}

/** The run fields the collector reads (REST: actions/runs/{id}). */
export interface ApiRun {
  id: number;
  name?: string;
  path?: string;
  run_attempt: number;
  head_sha: string;
  head_branch: string | null;
  event: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at?: string | null;
  pull_requests?: { number: number }[];
}

/** A pull request as commits/{sha}/pulls lists it (the fields the collector reads). */
export interface ApiPull {
  number: number;
  head: { ref: string; sha: string };
}

export interface ApiArtifact {
  id: number;
  name: string;
  expired: boolean;
}

const RETRY_STATUS = new Set([500, 502, 503, 504]);
const MAX_RETRY_AFTER_S = 60;

export class GitHubClient implements IssueApi {
  requests = 0;
  rateRemaining: number | null = null;
  private readonly base: string;
  private readonly fetch: FetchLike;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly budget: number;

  constructor(private readonly options: GitHubOptions) {
    this.base = `${options.apiUrl ?? 'https://api.github.com'}/repos/${options.repo}`;
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.budget = options.budget ?? 900;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      authorization: `Bearer ${this.options.token}`,
      'x-github-api-version': '2022-11-28',
      accept: 'application/vnd.github+json',
      'user-agent': 'matchday-metrics',
      ...extra,
    };
  }

  /** One API call with up to three retries on a server error or a short rate-limit wait. */
  private async call(
    method: string,
    path: string,
    body?: unknown,
    init: RequestInit = {},
  ): Promise<Response> {
    const url = path.startsWith('https://') ? path : `${this.base}${path}`;
    const what = `${method} ${path.replace(/^https:\/\/[^/]+\/repos\/[^/]+\/[^/]+/, '')}`;
    for (let attempt = 0; ; attempt++) {
      if (this.requests >= this.budget)
        throw new GitHubError(0, what, `request budget of ${this.budget} used up`);
      this.requests += 1;
      const response = await this.fetch(url, {
        method,
        headers: this.headers(body === undefined ? {} : { 'content-type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
        ...init,
      });
      const remaining = response.headers.get('x-ratelimit-remaining');
      if (remaining !== null) this.rateRemaining = Number(remaining);
      if (response.ok || (response.status >= 300 && response.status < 400)) return response;
      const retryAfter = Number(response.headers.get('retry-after') ?? NaN);
      const limited =
        response.status === 429 ||
        (response.status === 403 && (remaining === '0' || Number.isFinite(retryAfter)));
      if (attempt < 3 && RETRY_STATUS.has(response.status)) {
        await this.wait(1000 * 2 ** attempt);
        continue;
      }
      if (
        attempt < 3 &&
        limited &&
        Number.isFinite(retryAfter) &&
        retryAfter <= MAX_RETRY_AFTER_S
      ) {
        await this.wait(retryAfter * 1000);
        continue;
      }
      const text = await response.text();
      let detail = text.slice(0, 200);
      try {
        detail = (JSON.parse(text) as { message?: string }).message ?? detail;
      } catch {
        // not JSON: keep the text
      }
      throw new GitHubError(response.status, what, detail);
    }
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.call(method, path, body);
    const text = await response.text();
    return (text === '' ? {} : JSON.parse(text)) as T;
  }

  /** Every page of a list (Link: rel="next"); `key` names the array in an object reply. */
  private async paginate<T>(path: string, key: string | null, maxPages = 30): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = path;
    for (let page = 0; next && page < maxPages; page++) {
      const response = await this.call('GET', next);
      const data = (await response.json()) as Record<string, T[]> | T[];
      out.push(...(key === null ? (data as T[]) : ((data as Record<string, T[]>)[key] ?? [])));
      next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1] ?? null;
    }
    return out;
  }

  /** Follows a 302 to the storage host itself, so the token never goes there. */
  private async download(path: string): Promise<Response> {
    const first = await this.call('GET', path, undefined, { redirect: 'manual' });
    const location = first.headers.get('location');
    if (first.status < 300 || first.status >= 400 || !location) return first;
    this.requests += 1;
    const response = await this.fetch(location, { method: 'GET' });
    if (!response.ok)
      throw new GitHubError(response.status, `GET ${path} (storage)`, response.statusText);
    return response;
  }

  // ---------- Actions (actions: read) ----------

  getRun(id: number): Promise<ApiRun> {
    return this.json('GET', `/actions/runs/${id}`);
  }

  getRunAttempt(id: number, attempt: number): Promise<ApiRun> {
    return this.json('GET', `/actions/runs/${id}/attempts/${attempt}`);
  }

  /** Completed runs of a workflow file created on or after `since` (YYYY-MM-DD). */
  listWorkflowRuns(workflow: string, since: string): Promise<ApiRun[]> {
    return this.paginate(
      `/actions/workflows/${workflow}/runs?per_page=100&status=completed&created=${encodeURIComponent(`>=${since}`)}`,
      'workflow_runs',
    );
  }

  listJobs(runId: number, attempt: number): Promise<ApiJob[]> {
    return this.paginate(`/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`, 'jobs');
  }

  async listArtifacts(runId: number): Promise<ApiArtifact[]> {
    const artifacts = await this.paginate<ApiArtifact>(
      `/actions/runs/${runId}/artifacts?per_page=100`,
      'artifacts',
    );
    return artifacts.map(({ id, name, expired }) => ({ id, name, expired }));
  }

  async downloadArtifact(id: number): Promise<Uint8Array> {
    return new Uint8Array(
      await (await this.download(`/actions/artifacts/${id}/zip`)).arrayBuffer(),
    );
  }

  async jobLog(jobId: number): Promise<string> {
    return (await this.download(`/actions/jobs/${jobId}/logs`)).text();
  }

  /** The failure annotations of a job (a job id is its check run id; checks: read). */
  async annotations(checkRunId: number): Promise<string[]> {
    const list = await this.paginate<{ annotation_level: string; message: string }>(
      `/check-runs/${checkRunId}/annotations?per_page=100`,
      null,
      2,
    );
    return list.filter((a) => a.annotation_level === 'failure').map((a) => a.message);
  }

  /** The pull requests a commit is part of (pull-requests: read). One page: a commit is in few. */
  async pullRequestsForCommit(sha: string): Promise<ApiPull[]> {
    const pulls = await this.paginate<ApiPull>(
      `/commits/${encodeURIComponent(sha)}/pulls?per_page=100`,
      null,
      1,
    );
    return pulls.map(({ number, head }) => ({ number, head: { ref: head.ref, sha: head.sha } }));
  }

  // ---------- Issues (issues: write) ----------

  async ensureLabel(name: string): Promise<void> {
    try {
      await this.json('GET', `/labels/${encodeURIComponent(name)}`);
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 404) throw error;
      await this.json('POST', '/labels', {
        name,
        color: 'b60205',
        description: 'Opened and closed by the metrics collector (metrics/alerts.yaml)',
      });
    }
  }

  async listIssues(label: string): Promise<Issue[]> {
    type Raw = {
      number: number;
      title: string;
      body: string | null;
      state: 'open' | 'closed';
      labels: { name: string }[];
      pull_request?: unknown;
    };
    const raw = await this.paginate<Raw>(
      `/issues?state=all&labels=${encodeURIComponent(label)}&per_page=100`,
      null,
    );
    return raw.filter((i) => i.pull_request === undefined).map(toIssue);
  }

  async createIssue(title: string, body: string, labels: string[]): Promise<Issue> {
    return toIssue(await this.json('POST', '/issues', { title, body, labels }));
  }

  async updateIssue(
    number: number,
    patch: { body?: string; state?: 'open' | 'closed' },
  ): Promise<void> {
    await this.json('PATCH', `/issues/${number}`, patch);
  }

  async comment(number: number, body: string): Promise<void> {
    await this.json('POST', `/issues/${number}/comments`, { body });
  }
}

function toIssue(raw: {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  labels: { name: string }[];
}): Issue {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body,
    state: raw.state,
    labels: raw.labels.map((l) => l.name),
  };
}
