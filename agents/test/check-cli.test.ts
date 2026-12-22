/** The stub check itself, with fake programs in place of Claude Code: it must notice what it is there to notice. */
import { checkCli } from '../src/check-cli';
import type { CliRun, RunCli } from '../src/claude-cli';

/** A program that behaves like Claude Code: `body` is what it sends, `attempts` how often it tries a failing call. */
function program(body: (run: CliRun) => object, attempts = 1): RunCli {
  return async (run) => {
    let response: Response | null = null;
    for (let i = 0; i < attempts && !response?.ok; i++) {
      response = await fetch(`${run.env.ANTHROPIC_BASE_URL}/v1/messages`, {
        method: 'POST',
        body: JSON.stringify(body(run)),
      });
    }
    const text = await response!.text();
    const ok = response!.ok;
    const form = /"partial_json":("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
    const assistant = {
      type: 'assistant',
      message: { content: [{ type: 'text', text: text.includes('"prose"') ? 'prose' : '' }] },
    };
    const result = {
      type: 'result',
      subtype: ok && !form ? 'error_max_turns' : 'success',
      is_error: !ok || !form,
      num_turns: 2,
      api_error_status: ok ? null : response!.status,
      structured_output: form ? (JSON.parse(JSON.parse(form) as string) as unknown) : undefined,
    };
    return {
      code: ok && form ? 0 : 1,
      stdout: `${JSON.stringify(assistant)}\n${JSON.stringify(result)}\n`,
      stderr: '',
    };
  };
}
const honest = (run: CliRun) => ({
  model: 'm',
  tools: [{ name: 'DeferredToolPlaceholder' }, { name: 'StructuredOutput' }],
  system: run.args[run.args.indexOf('--system-prompt') + 1],
  messages: [{ role: 'user', content: run.stdin }],
});
const failed = async (run: RunCli) =>
  (await checkCli('m', { PATH: '/bin' }, run)).filter((c) => !c.ok).map((c) => c.name);

test('a locked-down call passes every check', async () => {
  expect(await failed(program(honest))).toEqual([]);
});

test('a tool, a CLAUDE.md in the request and a retry are each noticed', async () => {
  expect(
    await failed(
      program((r) => ({ ...honest(r), tools: [{ name: 'StructuredOutput' }, { name: 'Bash' }] })),
    ),
  ).toEqual(['the only tool is the answer form']);
  expect(
    await failed(program((r) => ({ ...honest(r), note: 'CHECK-CLI-MARKER-must-not-be-sent' }))),
  ).toEqual(['no CLAUDE.md, of the folder or the user']);
  expect(await failed(program(honest, 3))).toEqual(['a failed call is one request (no retries)']);
});

test('the check never uses the real sign-in', async () => {
  const seen: CliRun[] = [];
  const watch: RunCli = (run) => {
    seen.push(run);
    return program(honest)(run);
  };
  await checkCli('m', { PATH: '/bin', HOME: '/home/me', CLAUDE_CODE_OAUTH_TOKEN: 'real' }, watch);
  expect(seen).toHaveLength(3);
  for (const { env } of seen) {
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('');
    expect(env.HOME).not.toBe('/home/me');
    expect(env.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:/);
  }
});
