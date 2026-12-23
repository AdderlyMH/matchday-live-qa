/**
 * Where generated code runs, and the only place: a new Docker container per
 * run, from an image that holds a copy of the repo (agents/sandbox/Dockerfile).
 * No network, no mounts, no variables of the host. Files go in on stdin, one
 * result line comes out. `npm run bugtests:check` proves this with a test
 * that tries to get out (agents/sandbox/isolation.test.ts).
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { RunCli } from '../claude-cli';
import { runProcess } from '../claude-cli';

export const IMAGE = 'matchday/bug-tests-sandbox';
const BUILD_TIMEOUT_MS = 10 * 60_000;
/** The runner's own limit per tool. One test file takes about 4 s, the hand-written suite about 13 s. */
const toolTimeoutMs = (tests: number) => (tests > 1 ? 90_000 : 40_000);
/** Longer than two tools: only for a runner that hangs. */
const CONTAINER_TIMEOUT_MS = 200_000;

const messageSchema = z.object({
  ruleId: z.string().nullish(),
  severity: z.number(),
  message: z.string(),
  line: z.number().optional(),
});
const staticSchema = z.object({
  eslint: z.array(z.object({ filePath: z.string(), messages: z.array(messageSchema) })).nullable(),
  tsc: z.string(),
  tscCode: z.number().nullable(),
  stderr: z.string().optional(),
});
export type StaticOutput = z.infer<typeof staticSchema>;

const jestOutputSchema = z.object({ jest: z.unknown(), timedOut: z.boolean(), stderr: z.string() });
export interface JestOutput {
  jest: unknown;
  timedOut: boolean;
  stderr: string;
}

/** Files: repo path to text, written over the copy. Tests: paths relative to tv-web. */
export interface Sandbox {
  /** Builds the image; returns its id. */
  prepare(): Promise<string>;
  /** ESLint and tsc: reads the tests, runs none. */
  static(files: Record<string, string>, tests: string[]): Promise<StaticOutput>;
  jest(files: Record<string, string>, tests: string[]): Promise<JestOutput>;
}

export function dockerRunArgs(image: string, name: string): string[] {
  return [
    'run',
    '--rm',
    '--interactive',
    '--name',
    name,
    '--pull',
    'never',
    '--network',
    'none',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    'node',
    '--memory',
    '2g',
    '--memory-swap',
    '2g',
    '--cpus',
    '2',
    '--pids-limit',
    '256',
    image,
  ];
}

export interface DockerSandboxOptions {
  repoRoot: string;
  run?: RunCli;
}

export class DockerSandbox implements Sandbox {
  private image: string | null = null;
  private readonly run: RunCli;

  constructor(private readonly options: DockerSandboxOptions) {
    this.run = options.run ?? ((call) => runProcess('docker', call));
  }

  private docker(args: string[], stdin: string, timeoutMs: number) {
    return this.run({ args, cwd: this.options.repoRoot, env: process.env, stdin, timeoutMs });
  }

  async prepare(): Promise<string> {
    // Without provenance (it holds the build's time) an unchanged copy has the same image id, so a
    // second command that builds at the same time does not take this one's image away.
    const args = [
      'build',
      '--quiet',
      '--provenance=false',
      '-f',
      'agents/sandbox/Dockerfile',
      '-t',
      IMAGE,
      '.',
    ];
    const { code, stdout, stderr } = await this.docker(args, '', BUILD_TIMEOUT_MS);
    if (code !== 0)
      throw new Error(
        `the sandbox image was not built (exit ${code}): ${stderr.trim().slice(-600)}`,
      );
    this.image = stdout.trim();
    return this.image;
  }

  private async job(
    action: 'static' | 'jest',
    files: Record<string, string>,
    tests: string[],
  ): Promise<unknown> {
    if (!this.image) throw new Error('call prepare() first');
    const nonce = randomUUID();
    const name = `bug-tests-${nonce}`;
    const job = JSON.stringify({
      nonce,
      files,
      action,
      tests,
      timeoutMs: toolTimeoutMs(tests.length),
    });
    const { code, stdout, stderr } = await this.docker(
      dockerRunArgs(this.image, name),
      job,
      CONTAINER_TIMEOUT_MS,
    );
    const line = stdout.split('\n').find((l) => l.startsWith(nonce));
    if (line) return JSON.parse(line.slice(nonce.length));
    // The docker command may be gone while its container still runs.
    await this.docker(['kill', name], '', 20_000).catch(() => undefined);
    throw new Error(`the sandbox gave no result (exit ${code}): ${stderr.trim().slice(-600)}`);
  }

  async static(files: Record<string, string>, tests: string[]): Promise<StaticOutput> {
    return staticSchema.parse(await this.job('static', files, tests));
  }

  async jest(files: Record<string, string>, tests: string[]): Promise<JestOutput> {
    return jestOutputSchema.parse(await this.job('jest', files, tests));
  }
}

const reportSchema = z.object({
  testResults: z.array(
    z.object({
      name: z.string(),
      message: z.string().default(''),
      assertionResults: z.array(
        z.object({
          fullName: z.string(),
          status: z.string(),
          failureDetails: z.array(z.unknown()).nullish(),
          failureMessages: z.array(z.string()).nullish(),
        }),
      ),
    }),
  ),
});

export interface RanTest {
  /** Relative to tv-web. */
  file: string;
  title: string;
  passed: boolean;
  /** Failed, and one of Jest's matchers says so. */
  assertion: boolean;
  message: string;
}
export type JestRead = { kind: 'ran'; tests: RanTest[] } | { kind: 'broken'; why: string };

const matched = z.object({ matcherResult: z.object({ pass: z.boolean() }) });
// Built from a character code: a control character in a regex literal is a lint error.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const clean = (text: string) => text.replace(ANSI, '').trim();

/** What Jest reported. A file that could not run (syntax, import, timeout) is "broken", not a failed test. */
export function readJest(output: JestOutput): JestRead {
  if (output.timedOut) return { kind: 'broken', why: 'did not finish in time' };
  const parsed = reportSchema.safeParse(output.jest);
  if (!parsed.success)
    return { kind: 'broken', why: `Jest gave no report: ${clean(output.stderr).slice(-300)}` };
  const tests: RanTest[] = [];
  for (const suite of parsed.data.testResults) {
    if (suite.assertionResults.length === 0)
      return { kind: 'broken', why: clean(suite.message).slice(0, 600) || 'no test in the file' };
    for (const t of suite.assertionResults)
      tests.push({
        file: suite.name.replace(/^.*\/tv-web\//, ''),
        title: t.fullName,
        passed: t.status === 'passed',
        assertion:
          t.status === 'failed' &&
          (t.failureDetails ?? []).some((d) => matched.safeParse(d).success),
        message: clean((t.failureMessages ?? []).join('\n')).slice(0, 1200),
      });
  }
  return tests.length === 0 ? { kind: 'broken', why: 'no test ran' } : { kind: 'ran', tests };
}
