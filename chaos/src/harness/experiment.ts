/**
 * What every experiment shares: the stack's endpoints, a Toxiproxy client,
 * the clean-proxy guard, and a result file with the experiment's id, risk,
 * hypothesis and key numbers, which the runner turns into the summary.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { endpoints, EXPECTED_PROXIES } from '../stack/stack';
import type { StackEndpoints } from '../stack/stack';
import { ToxiproxyClient } from '../toxiproxy/client';
import { assertCleanProxies } from '../toxiproxy/guard';
import { LiveSimControl, VoteControl } from './control';

export interface ExperimentInfo {
  /** CH-001 … */
  id: string;
  risk: string;
  hypothesis: string;
  fault: string;
}

export interface ResultFile extends ExperimentInfo {
  iteration: number;
  numbers: Record<string, unknown>;
}

export const REPORTS_DIR =
  process.env.CHAOS_REPORTS_DIR ?? path.resolve(__dirname, '..', '..', 'reports');

export class Experiment {
  readonly stack: StackEndpoints = endpoints();
  readonly toxiproxy = new ToxiproxyClient(this.stack.toxiproxy);
  readonly liveSim = new LiveSimControl(this.stack.liveSimDirect);
  readonly vote = new VoteControl(this.stack.voteDirect);
  private readonly file: string;
  private readonly result: ResultFile;

  constructor(readonly info: ExperimentInfo) {
    const iteration = Number(process.env.CHAOS_ITERATION ?? '1');
    this.result = { ...info, iteration, numbers: {} };
    const dir = path.join(REPORTS_DIR, 'results');
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, `${info.id}.${iteration}.json`);
    this.flush();
  }

  /** Refuses to go on if a proxy is missing or a toxic is left from an earlier run. */
  async assertClean(): Promise<void> {
    await assertCleanProxies(this.toxiproxy, EXPECTED_PROXIES);
  }

  /** Records a key number (written at once, so a failed run keeps what it measured). */
  note(key: string, value: unknown): void {
    this.result.numbers[key] = value;
    this.flush();
  }

  private flush(): void {
    writeFileSync(this.file, `${JSON.stringify(this.result, null, 2)}\n`);
  }
}
