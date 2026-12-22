import { deflateRawSync } from 'node:zlib';
import type { ActionsApi } from '../../src/collect';
import type { ApiArtifact, ApiPull, ApiRun } from '../../src/github';
import { GitHubError } from '../../src/github';
import type { ApiJob } from '../../src/record';

/** A stored zip of files (enough for readZip). */
export function zipOf(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    parts.push(local, n, data);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

/** A fake of the Actions part of the API, with counters. */
export class FakeActions implements ActionsApi {
  requests = 0;
  rateRemaining: number | null = 1000;
  runs: Record<string, ApiRun[]> = { 'ci.yml': [], 'chaos.yml': [] };
  jobs = new Map<string, ApiJob[]>();
  artifacts = new Map<number, (ApiArtifact & { files: Record<string, string> })[]>();
  logs = new Map<number, string>();
  notes = new Map<number, string[]>();
  /** Pull requests per commit sha (commits/{sha}/pulls). */
  pulls = new Map<string, ApiPull[]>();
  pullCalls: string[] = [];
  failOn: string | null = null;
  private count(what: string): void {
    this.requests += 1;
    if (this.failOn && what.startsWith(this.failOn))
      throw new GitHubError(0, what, 'request budget of 2 used up');
  }
  async getRun(id: number): Promise<ApiRun> {
    this.count(`run ${id}`);
    return Promise.resolve(
      [...this.runs['ci.yml']!, ...this.runs['chaos.yml']!].find((r) => r.id === id)!,
    );
  }
  async getRunAttempt(id: number, attempt: number): Promise<ApiRun> {
    this.count(`attempt ${id}`);
    return this.getRun(id).then((r) => ({ ...r, run_attempt: attempt }));
  }
  async listWorkflowRuns(workflow: string): Promise<ApiRun[]> {
    this.count(`runs ${workflow}`);
    return Promise.resolve(this.runs[workflow] ?? []);
  }
  async listJobs(runId: number, attempt: number): Promise<ApiJob[]> {
    this.count(`jobs ${runId}`);
    return Promise.resolve(this.jobs.get(`${runId}/${attempt}`) ?? []);
  }
  async listArtifacts(runId: number): Promise<ApiArtifact[]> {
    this.count(`artifacts ${runId}`);
    return Promise.resolve(
      (this.artifacts.get(runId) ?? []).map(({ id, name, expired }) => ({ id, name, expired })),
    );
  }
  async downloadArtifact(id: number): Promise<Uint8Array> {
    this.count(`download ${id}`);
    const artifact = [...this.artifacts.values()].flat().find((a) => a.id === id)!;
    return Promise.resolve(zipOf(artifact.files));
  }
  async jobLog(jobId: number): Promise<string> {
    this.count(`log ${jobId}`);
    return Promise.resolve(this.logs.get(jobId) ?? '');
  }
  async annotations(jobId: number): Promise<string[]> {
    this.count(`annotations ${jobId}`);
    return Promise.resolve(this.notes.get(jobId) ?? []);
  }
  async pullRequestsForCommit(sha: string): Promise<ApiPull[]> {
    this.count(`pulls ${sha}`);
    this.pullCalls.push(sha);
    return Promise.resolve(this.pulls.get(sha) ?? []);
  }
}
