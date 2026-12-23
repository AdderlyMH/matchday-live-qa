/**
 * Claude through Claude Code's headless mode, on the user's subscription
 * (docs/adr/0018-triage-agent.md, "The call"). The model gets a system
 * prompt and one user message and nothing else: no tools, no MCP servers, no
 * settings, hooks, skills or CLAUDE.md, no file or network access. Flags:
 * https://code.claude.com/docs/en/headless and /cli-reference; what they
 * really send is checked by `npm run triage:check-cli`.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ANSWER_JSON_SCHEMA } from './answer';
import type { ModelReply, Prompt, TriageModel } from './model';
import { ModelError } from './model';

const CALL_TIMEOUT_MS = 180_000;

export function claudeArgs(
  model: string,
  system: string,
  schema: string = ANSWER_JSON_SCHEMA,
): string[] {
  return [
    '-p',
    // One JSON event per line: keeps what the model said also when it does not fit the schema.
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    schema,
    '--model',
    model,
    '--effort',
    'medium',
    '--system-prompt',
    system,
    // No built-in tools, and no MCP tools (--tools does not cover those). Not '*': it also denies
    // StructuredOutput, the synthetic tool --json-schema answers through. It reaches nothing.
    '--tools',
    '',
    '--disallowedTools',
    'mcp__*',
    '--strict-mcp-config',
    // No CLAUDE.md, hooks, plugins, skills or memory. Not --bare: it ignores CLAUDE_CODE_OAUTH_TOKEN.
    '--safe-mode',
    '--restricted',
    '--disable-slash-commands',
    '--permission-prompts',
    'none',
    '--no-session-persistence',
    // One request: with more turns Claude Code asks again when the answer does not fit the schema.
    '--max-turns',
    '1',
  ];
}

/** The only variables the child process sees. Never ANTHROPIC_API_KEY (it would win over the subscription) or GITHUB_TOKEN. */
const PASSED = [
  'PATH',
  'Path',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
  'TEMP',
  'TMP',
  'TMPDIR',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_OAUTH_TOKEN',
];

export function childEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    // One request per question: a failed call is reported, never repeated (CLAUDE.md: no retries).
    CLAUDE_CODE_MAX_RETRIES: '0',
  };
  for (const key of PASSED) {
    const value = env[key];
    if (value !== undefined && value !== '') out[key] = value;
  }
  return out;
}

export interface CliRun {
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  stdin: string;
  timeoutMs: number;
}
export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}
export type RunCli = (run: CliRun) => Promise<CliResult>;

/** Runs a program without a shell, so no text is ever interpreted by one. */
export function runProcess(program: string, run: CliRun): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, run.args, {
      cwd: run.cwd,
      env: run.env,
      windowsHide: true,
    });
    // Not spawn's own `timeout`: Node leaves that timer running when the program does not exist.
    const timer = setTimeout(() => child.kill(), run.timeoutMs);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        new ModelError(
          'cli',
          error.code === 'ENOENT'
            ? `${program} was not found: ${program === 'docker' ? 'install Docker' : 'install Claude Code and sign in'} (agents/README.md)`
            : `${program}: ${error.message}`,
        ),
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    // The program can exit without reading its input (a bad flag): that is reported by its exit code.
    child.stdin.on('error', () => undefined);
    child.stdin.end(run.stdin);
  });
}

const resultSchema = z.object({
  type: z.literal('result'),
  subtype: z.string().optional(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  num_turns: z.number(),
  api_error_status: z.number().nullish(),
  total_cost_usd: z.number().nullish(),
  duration_ms: z.number().nullish(),
  permission_denials: z.array(z.unknown()).default([]),
});
const assistantSchema = z.object({
  type: z.literal('assistant'),
  message: z.object({
    content: z.array(
      z.object({ type: z.string(), text: z.string().optional(), input: z.unknown().optional() }),
    ),
  }),
});

/** What the model wrote: the input of its StructuredOutput call, else its text. */
function said(events: readonly unknown[]): string {
  const blocks = events.flatMap((e) => assistantSchema.safeParse(e).data?.message.content ?? []);
  const call = blocks.find((b) => b.type === 'tool_use');
  return call ? JSON.stringify(call.input) : blocks.map((b) => b.text ?? '').join('');
}

export function readResult({ code, stdout, stderr }: CliResult): ModelReply {
  let events: unknown[];
  try {
    events = stdout
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as unknown);
    if (events.length === 0) throw new Error('no output');
  } catch {
    const text = (stderr.trim() || stdout.trim() || 'no output').slice(0, 300);
    throw new ModelError('cli', `claude (exit ${code}) printed not the JSON result but: ${text}`);
  }
  const parsed = resultSchema.safeParse(events.at(-1));
  if (!parsed.success)
    throw new ModelError('cli', `not the JSON result expected: ${parsed.error.issues[0]?.message}`);
  const r = parsed.data;
  if (r.permission_denials.length > 0)
    throw new ModelError('cli', 'the model tried to use a tool; it must have none');
  const reply = (text: string): ModelReply => ({
    text,
    cost_usd: r.total_cost_usd ?? null,
    duration_ms: r.duration_ms ?? null,
  });
  // The model answered, but not in the form asked for: one request, judged by the checks like any other.
  if (r.subtype === 'error_max_turns') return reply(said(events));
  if (r.is_error || code !== 0) {
    const status = r.api_error_status ?? null;
    const kind =
      status === 429 ? 'limit' : status === 401 || status === 403 ? 'auth' : status ? 'api' : 'cli';
    throw new ModelError(kind, `claude failed (exit ${code}, status ${status}): ${r.result ?? ''}`);
  }
  // Claude Code counts the StructuredOutput call as a second turn of the same request.
  if (r.num_turns > 2) throw new ModelError('cli', `${r.num_turns} turns: more than one request`);
  return reply(
    r.structured_output === undefined ? said(events) : JSON.stringify(r.structured_output),
  );
}

export interface ClaudeCliOptions {
  model: string;
  env: Record<string, string | undefined>;
  run?: RunCli;
  /** Added to the allowed variables (check-cli points the call at a local stub). */
  extraEnv?: Record<string, string>;
  /** The JSON schema of the answer (default: the triage agent's). */
  schema?: string;
  timeoutMs?: number;
}

export class ClaudeCli implements TriageModel {
  readonly name: string;
  private readonly run: RunCli;

  constructor(private readonly options: ClaudeCliOptions) {
    this.name = options.model;
    this.run = options.run ?? ((call) => runProcess('claude', call));
  }

  async ask(prompt: Prompt): Promise<ModelReply> {
    const cwd = mkdtempSync(join(tmpdir(), 'triage-'));
    try {
      const result = await this.run({
        args: claudeArgs(this.options.model, prompt.system, this.options.schema),
        cwd,
        env: { ...childEnv(this.options.env), ...this.options.extraEnv },
        stdin: prompt.user,
        timeoutMs: this.options.timeoutMs ?? CALL_TIMEOUT_MS,
      });
      return readResult(result);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
}
