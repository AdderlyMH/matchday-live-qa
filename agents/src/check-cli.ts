/**
 * What the installed Claude Code really sends for the triage call, against a
 * stub of the API on this machine: no token, no quota, no network. It proves
 * the flags of claude-cli.ts for the version in use (agents/README.md): no
 * tools, one request also when it fails, and nothing of the folder or the
 * user's settings in the request.
 */
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeCli, runProcess } from './claude-cli';
import type { RunCli } from './claude-cli';
import { ModelError } from './model';

const MARKER = 'CHECK-CLI-MARKER-must-not-be-sent';
/** What is asked for and what the stub answers. Default: the triage agent's (its schema, no answers). */
export interface CheckForm {
  schema?: string;
  reply: string;
}
const TRIAGE_FORM: CheckForm = { reply: '{"answers":[]}' };

interface Seen {
  tools?: { name?: string }[];
  system?: unknown;
  messages?: unknown;
}

/** What --json-schema adds: the form the answer goes into, and a placeholder. Neither can reach anything. */
const ANSWER_TOOLS = ['StructuredOutput', 'DeferredToolPlaceholder'];

/** answer: through the form; prose: text instead, which does not fit; 529: the API fails. */
type Mode = 'answer' | 'prose' | 529;

const sse = (model: unknown, mode: Mode, reply: string): string =>
  (
    [
      {
        type: 'message_start',
        message: {
          id: 'msg_stub',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block:
          mode === 'answer'
            ? { type: 'tool_use', id: 'toolu_stub', name: 'StructuredOutput', input: {} }
            : { type: 'text', text: '' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta:
          mode === 'answer'
            ? { type: 'input_json_delta', partial_json: reply }
            : { type: 'text_delta', text: 'prose' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: mode === 'answer' ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: 'message_stop' },
    ] as { type: string }[]
  )
    .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join('');

async function against(
  mode: Mode,
  model: string,
  env: Record<string, string | undefined>,
  run: RunCli,
  form: CheckForm,
): Promise<{ seen: Seen[]; text: string | null; error: string | null }> {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (text: string) => (body += text));
    request.on('end', () => {
      if (!/^\/v1\/messages(\?|$)/.test(request.url ?? '')) {
        response.writeHead(404).end('{}');
        return;
      }
      const json = JSON.parse(body) as Seen & { model?: unknown };
      seen.push(json);
      if (mode !== 529) {
        response
          .writeHead(200, { 'content-type': 'text/event-stream' })
          .end(sse(json.model, mode, form.reply));
      } else {
        response
          .writeHead(mode, { 'content-type': 'application/json' })
          .end('{"type":"error","error":{"type":"overloaded_error","message":"stub"}}');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // An empty configuration folder: not signed in, so nothing here can use the subscription.
  const home = mkdtempSync(join(tmpdir(), 'triage-check-'));
  try {
    const cli = new ClaudeCli({
      model,
      env,
      schema: form.schema,
      extraEnv: {
        HOME: home,
        USERPROFILE: home,
        CLAUDE_CONFIG_DIR: home,
        CLAUDE_CODE_OAUTH_TOKEN: '',
        ANTHROPIC_API_KEY: 'sk-stub-not-a-key',
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      },
      run: (call) => {
        writeFileSync(join(call.cwd, 'CLAUDE.md'), MARKER);
        writeFileSync(join(home, 'CLAUDE.md'), MARKER);
        return run(call);
      },
    });
    const reply = await cli.ask({ system: 'CHECK system prompt', user: 'CHECK user text' });
    return { seen, text: reply.text, error: null };
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    return { seen, text: null, error: `${error.kind}: ${error.message}` };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(home, { recursive: true, force: true });
  }
}

export interface CliCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export async function checkCli(
  model: string,
  env: Record<string, string | undefined>,
  run: RunCli = (call) => runProcess('claude', call),
  form: CheckForm = TRIAGE_FORM,
): Promise<CliCheck[]> {
  const [good, prose, failing] = await Promise.all([
    against('answer', model, env, run, form),
    against('prose', model, env, run, form),
    against(529, model, env, run, form),
  ]);
  const request = good.seen[0];
  const text = JSON.stringify(request ?? {});
  const tools = (request?.tools ?? []).map((t) => t.name ?? 'unnamed');
  return [
    {
      name: 'one request, and its reply is read',
      ok: good.seen.length === 1 && good.text === form.reply,
      detail: `${good.seen.length} request(s), ${good.error ?? 'reply read'}`,
    },
    {
      name: 'the only tool is the answer form',
      ok: tools.includes('StructuredOutput') && tools.every((name) => ANSWER_TOOLS.includes(name)),
      detail: tools.join(', ') || 'none',
    },
    {
      name: 'the system prompt and the user text arrive',
      ok:
        JSON.stringify(request?.system ?? '').includes('CHECK system prompt') &&
        JSON.stringify(request?.messages ?? '').includes('CHECK user text'),
      detail: `${text.length} characters sent`,
    },
    {
      name: 'no CLAUDE.md, of the folder or the user',
      ok: request !== undefined && !text.includes(MARKER),
      detail: text.includes(MARKER) ? 'the marker was sent' : 'the marker was not sent',
    },
    {
      name: 'an answer outside the form is one request, and is kept',
      ok: prose.seen.length === 1 && prose.text === 'prose',
      detail: `${prose.seen.length} request(s), ${prose.error ?? 'text kept'}`,
    },
    {
      name: 'a failed call is one request (no retries)',
      ok: failing.seen.length === 1 && (failing.error ?? '').startsWith('api:'),
      detail: `${failing.seen.length} request(s), ${failing.error ?? 'no error'}`,
    },
  ];
}
