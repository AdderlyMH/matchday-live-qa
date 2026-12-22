/** The locked-down call: what is passed to Claude Code, and how its replies are read. No Claude is called. */
import { existsSync, readdirSync } from 'node:fs';
import { childEnv, ClaudeCli, claudeArgs, runProcess } from '../src/claude-cli';
import type { CliRun, RunCli } from '../src/claude-cli';
import { ModelError } from '../src/model';

const ok = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  // Claude Code counts the StructuredOutput call as a second turn; it is still one request.
  num_turns: 2,
  result: '{"answers":[]}',
  structured_output: { answers: [] },
  total_cost_usd: 0.02,
  duration_ms: 1200,
  permission_denials: [],
};
const replying =
  (stdout: unknown, code = 0, stderr = ''): RunCli =>
  () =>
    Promise.resolve({
      code,
      stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout),
      stderr,
    });
const prompt = { system: 'SYSTEM', user: 'USER' };

test('no tools, no MCP, no settings, no project files, one turn, nothing saved', () => {
  const args = claudeArgs('claude-sonnet-5-6', 'SYSTEM');
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  expect(after('--tools')).toBe('');
  expect(args).toEqual(
    expect.arrayContaining([
      '-p',
      '--strict-mcp-config',
      '--safe-mode',
      '--restricted',
      '--disable-slash-commands',
      '--no-session-persistence',
    ]),
  );
  // Not '*': it denies StructuredOutput, the synthetic tool --json-schema answers through.
  // check-cli proves that no other tool is offered.
  expect(after('--disallowedTools')).toBe('mcp__*');
  expect(args).not.toContain('*');
  expect(after('--max-turns')).toBe('1');
  // stream-json keeps what the model said when it does not fit the schema.
  expect(after('--output-format')).toBe('stream-json');
  expect(args).toContain('--verbose');
  expect(JSON.parse(after('--json-schema')!)).toMatchObject({
    additionalProperties: false,
    required: ['answers'],
    properties: {
      answers: {
        items: {
          additionalProperties: false,
          required: ['failure', 'label', 'evidence', 'next_step'],
          properties: { label: { enum: ['product', 'test', 'environment', 'infra', 'unsure'] } },
        },
      },
    },
  });
  expect(after('--model')).toBe('claude-sonnet-5-6');
  expect(after('--system-prompt')).toBe('SYSTEM');
  // --bare ignores the subscription token (code.claude.com/docs/en/headless).
  expect(args).not.toContain('--bare');
  expect(args.join(' ')).not.toMatch(/bypass|dangerously/);
});

test('the child gets the subscription token and nothing else of value', () => {
  const env = childEnv({
    PATH: '/bin',
    HOME: '/home/runner',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
    ANTHROPIC_API_KEY: 'would be billed, and wins over the subscription',
    GITHUB_TOKEN: 'gh',
    CLAUDECODE: '1',
    GRAFANA_ADMIN_PASSWORD: 'x',
  });
  expect(env).toMatchObject({
    PATH: '/bin',
    HOME: '/home/runner',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
  });
  expect(Object.keys(env)).not.toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY']));
  expect(JSON.stringify(env)).not.toMatch(/billed|"gh"|GRAFANA|CLAUDECODE"/);
  expect(env.CLAUDE_CODE_MAX_RETRIES).toBe('0');
});

test('the untrusted text goes in on stdin, from a new empty folder that is removed afterwards', async () => {
  let seen: CliRun | null = null;
  let files: string[] = ['not looked at'];
  const model = new ClaudeCli({
    model: 'm',
    env: { PATH: '/bin' },
    run: (call) => {
      seen = call;
      files = readdirSync(call.cwd);
      return replying(ok)(call);
    },
  });
  expect(await model.ask(prompt)).toEqual({
    text: '{"answers":[]}',
    cost_usd: 0.02,
    duration_ms: 1200,
  });
  expect(seen!.stdin).toBe('USER');
  expect(seen!.args.join(' ')).not.toContain('USER');
  expect(files).toEqual([]);
  expect(existsSync(seen!.cwd)).toBe(false);
});

test.each<[string, RunCli, string, RegExp]>([
  [
    'a usage limit',
    replying({ ...ok, is_error: true, api_error_status: 429, result: 'limit' }, 1),
    'limit',
    /limit/,
  ],
  ['no sign-in', replying({ ...ok, is_error: true, api_error_status: 401 }, 1), 'auth', /./],
  ['another API error', replying({ ...ok, is_error: true, api_error_status: 500 }, 1), 'api', /./],
  ['a bad flag', replying('', 1, 'error: unknown option'), 'cli', /unknown option/],
  ['output that is not JSON', replying('hello'), 'cli', /not the JSON/],
  ['more than one turn', replying({ ...ok, num_turns: 3 }), 'cli', /turns/],
  ['a tool call', replying({ ...ok, permission_denials: [{}] }), 'cli', /tool/],
])('%s is a ModelError', async (_what, run, kind, text) => {
  const error = await new ClaudeCli({ model: 'm', env: {}, run }).ask(prompt).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ModelError);
  expect(error).toMatchObject({ kind });
  expect((error as Error).message).toMatch(text);
});

describe('an answer that does not fit the schema is an answer to reject, not a failed call', () => {
  const stopped = {
    type: 'result',
    subtype: 'error_max_turns',
    is_error: true,
    num_turns: 2,
    errors: ['Reached maximum number of turns (1)'],
    permission_denials: [],
    total_cost_usd: 0.01,
    duration_ms: 9,
  };
  const said = (...content: object[]) =>
    [{ type: 'system' }, { type: 'assistant', message: { content } }, stopped]
      .map((e) => JSON.stringify(e))
      .join('\n');
  const ask = (stdout: string) =>
    new ClaudeCli({ model: 'm', env: {}, run: replying(stdout, 1) }).ask(prompt);

  test('what the model put in the tool call is kept, for the checks and the report', async () => {
    const input = { answers: [], _: null };
    const reply = await ask(said({ type: 'tool_use', name: 'StructuredOutput', input }));
    expect(JSON.parse(reply.text)).toEqual(input);
  });
  test('so is text written instead of the tool call', async () => {
    expect((await ask(said({ type: 'text', text: 'It is a bug.' }))).text).toBe('It is a bug.');
  });
});

describe('runProcess', () => {
  const base = {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH },
    stdin: 'in',
    timeoutMs: 20_000,
  };
  test('passes stdin and arguments through unchanged (no shell), and returns code and output', async () => {
    const args = [
      '-e',
      'process.stdin.pipe(process.stdout);console.error(process.argv[1])',
      'a "b" $c',
    ];
    const result = await runProcess(process.execPath, { ...base, args });
    expect(result).toMatchObject({ code: 0, stdout: 'in' });
    expect(result.stderr.trim()).toBe('a "b" $c');
  });
  test('a missing program says how to install it', async () => {
    await expect(runProcess('no-such-program-here', { ...base, args: [] })).rejects.toThrow(
      /not found.*Claude Code/,
    );
  });
  test('a missing program leaves no timer behind (it would keep the command open for the whole timeout)', async () => {
    const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    const before = timers();
    await runProcess('no-such-program-here', { ...base, args: [] }).catch(() => undefined);
    expect(timers()).toBe(before);
  });
});
