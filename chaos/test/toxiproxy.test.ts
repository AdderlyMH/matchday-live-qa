import { ToxiproxyClient, ToxiproxyError } from '../src/toxiproxy/client';
import type { ProxyState, ToxicSpec } from '../src/toxiproxy/client';
import {
  assertCleanProxies,
  CLEAR_HINT,
  proxyProblems,
  ToxicGuardError,
  ToxicScope,
  withToxics,
} from '../src/toxiproxy/guard';
import { FakeHttpServer, hang, json } from './support/fakes';
import type { Answer } from './support/fakes';

const EXPECTED = [
  { name: 'live-sim', listen: '0.0.0.0:6000', upstream: 'live-sim:4000' },
  { name: 'vote-service', listen: '0.0.0.0:6100', upstream: 'vote-service:4100' },
];

function proxy(name: string, upstream: string, toxics: ProxyState['toxics'] = [], enabled = true) {
  // 2.13 adds an internal Logger field; the client drops it.
  return { name, listen: '[::]:6000', upstream, enabled, Logger: {}, toxics };
}

const CLEAN = {
  'live-sim': proxy('live-sim', 'live-sim:4000'),
  'vote-service': proxy('vote-service', 'vote-service:4100'),
};

const RESET: ToxicSpec = {
  name: 'cut',
  type: 'reset_peer',
  stream: 'downstream',
  attributes: { timeout: 0 },
};
const RESET_STATE = {
  name: 'cut',
  type: 'reset_peer',
  stream: 'downstream' as const,
  toxicity: 1,
  attributes: { timeout: 0 },
};
/** live-sim's proxy as GET /proxies/live-sim answers once it is clean. */
const LIVE = CLEAN['live-sim'];
const noContent: Answer = (_req, res) => {
  res.writeHead(204).end();
};

let server: FakeHttpServer;
let client: ToxiproxyClient;

beforeEach(async () => {
  server = await FakeHttpServer.start();
  client = new ToxiproxyClient(`${server.url}/`, { timeoutMs: 2_000 });
});

afterEach(async () => {
  await server.close();
});

describe('ToxiproxyClient', () => {
  test('reads the version (JSON or plain text) and the proxies, without Toxiproxy internals', async () => {
    server.script(
      json(200, { version: '2.13.0' }),
      (_req, res) => res.end('2.12.0\n'),
      json(200, CLEAN),
      json(200, CLEAN['live-sim']),
    );
    expect(await client.version()).toBe('2.13.0');
    expect(await client.version()).toBe('2.12.0');
    expect(await client.proxies()).toEqual({
      'live-sim': {
        name: 'live-sim',
        listen: '[::]:6000',
        upstream: 'live-sim:4000',
        enabled: true,
        toxics: [],
      },
      'vote-service': {
        name: 'vote-service',
        listen: '[::]:6000',
        upstream: 'vote-service:4100',
        enabled: true,
        toxics: [],
      },
    });
    expect(await client.proxy('live-sim')).not.toHaveProperty('Logger');
    expect(server.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /version',
      'GET /version',
      'GET /proxies',
      'GET /proxies/live-sim',
    ]);
    expect(client.url).toBe(server.url);
  });

  test('sends each call to its documented endpoint', async () => {
    server.script(
      json(201, { proxies: [CLEAN['live-sim']] }),
      json(201, CLEAN['live-sim']),
      json(200, { ...CLEAN['live-sim'], enabled: false }),
      noContent,
      json(200, RESET_STATE),
      json(200, [RESET_STATE]),
      json(200, { ...RESET_STATE, attributes: { timeout: 5 } }),
      noContent,
      noContent,
    );
    expect(await client.populate(EXPECTED.slice(0, 1))).toHaveLength(1);
    await client.createProxy(EXPECTED[0] as (typeof EXPECTED)[0]);
    expect((await client.setEnabled('live-sim', false)).enabled).toBe(false);
    await client.deleteProxy('live-sim');
    expect(await client.addToxic('live-sim', RESET)).toEqual(RESET_STATE);
    expect(await client.toxics('live-sim')).toEqual([RESET_STATE]);
    await client.updateToxic('live-sim', 'cut', { timeout: 5 });
    await client.removeToxic('live-sim', 'cut');
    await client.reset();

    expect(
      server.requests.map((r) => [
        r.method,
        r.url,
        r.body ? (JSON.parse(r.body) as unknown) : null,
      ]),
    ).toEqual([
      ['POST', '/populate', EXPECTED.slice(0, 1)],
      ['POST', '/proxies', EXPECTED[0]],
      ['POST', '/proxies/live-sim', { enabled: false }],
      ['DELETE', '/proxies/live-sim', null],
      ['POST', '/proxies/live-sim/toxics', { toxicity: 1, ...RESET }],
      ['GET', '/proxies/live-sim/toxics', null],
      ['POST', '/proxies/live-sim/toxics/cut', { attributes: { timeout: 5 } }],
      ['DELETE', '/proxies/live-sim/toxics/cut', null],
      ['POST', '/reset', null],
    ]);
  });

  test('a non-2xx answer is a ToxiproxyError with the status and body', async () => {
    server.script(json(404, { error: 'proxy not found', status: 404 }));
    const error = await client.proxy('nope').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ToxiproxyError);
    expect(error).toMatchObject({ method: 'GET', path: '/proxies/nope', status: 404 });
    expect(String(error)).toContain('proxy not found');
  });

  test('a Toxiproxy that does not answer fails at the client timeout', async () => {
    server.script(hang);
    const slow = new ToxiproxyClient(server.url, { timeoutMs: 50 });
    await expect(slow.version()).rejects.toThrow();
  });
});

describe('the guard', () => {
  test('proxyProblems lists missing, misdirected and disabled proxies and every toxic', () => {
    expect(proxyProblems({}, EXPECTED)).toEqual([
      'proxy live-sim is missing',
      'proxy vote-service is missing',
    ]);
    expect(
      proxyProblems(
        {
          'live-sim': { ...proxy('live-sim', 'elsewhere:1', [RESET_STATE], false) },
          'vote-service': proxy('vote-service', 'vote-service:4100'),
        },
        EXPECTED,
      ),
    ).toEqual([
      'proxy live-sim points at elsewhere:1, not live-sim:4000',
      'proxy live-sim is disabled',
      'toxic left on live-sim: cut (reset_peer downstream timeout=0)',
    ]);
    expect(proxyProblems(CLEAN, EXPECTED)).toEqual([]);
  });

  test('assertCleanProxies refuses to start on leftover toxics and says how to clear them', async () => {
    server.script(
      json(200, CLEAN),
      json(200, { ...CLEAN, 'live-sim': proxy('live-sim', 'live-sim:4000', [RESET_STATE]) }),
      json(200, {}),
    );
    await expect(assertCleanProxies(client, EXPECTED)).resolves.toBeUndefined();
    const leftover = await assertCleanProxies(client, EXPECTED).catch((e: unknown) => e);
    expect(leftover).toBeInstanceOf(ToxicGuardError);
    expect(String(leftover)).toContain('toxic left on live-sim: cut');
    expect(String(leftover)).toContain(CLEAR_HINT);
    expect(String(leftover)).toContain('npm run chaos:clear');
    const missing = await assertCleanProxies(client, EXPECTED).catch((e: unknown) => e);
    expect(String(missing)).toContain('npm run chaos:up');
  });

  test('a scope removes what it added, refuses to remove what it did not, and checks the proxy is clean', async () => {
    server.script(json(200, RESET_STATE), noContent, json(200, LIVE));
    const scope = new ToxicScope(client);
    await scope.add('live-sim', RESET);
    expect(scope.active).toEqual([{ proxy: 'live-sim', name: 'cut' }]);
    await expect(scope.remove('live-sim', 'other')).rejects.toThrow(/was not added here/);
    await scope.cleanup();
    expect(scope.active).toEqual([]);
    expect(server.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'POST /proxies/live-sim/toxics',
      'DELETE /proxies/live-sim/toxics/cut',
      'GET /proxies/live-sim',
    ]);
  });

  test('cleanup accepts a toxic that is already gone, but fails on any other error or a toxic left behind', async () => {
    server.script(json(200, RESET_STATE), json(404, { error: 'toxic not found' }), json(200, LIVE));
    const gone = new ToxicScope(client);
    await gone.add('live-sim', RESET);
    await expect(gone.cleanup()).resolves.toBeUndefined();

    server.script(
      json(200, RESET_STATE),
      json(500, { error: 'boom' }),
      json(200, { ...LIVE, toxics: [{ ...RESET_STATE, name: 'stray' }] }),
    );
    const broken = new ToxicScope(client);
    await broken.add('live-sim', RESET);
    const error = await broken.cleanup().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ToxicGuardError);
    expect(String(error)).toContain('live-sim/cut');
    expect(String(error)).toContain('still on live-sim: stray (reset_peer downstream timeout=0)');
  });

  test('withToxics cleans up after the body, whether it returns or throws', async () => {
    server.script(json(200, RESET_STATE), noContent, json(200, LIVE));
    await expect(
      withToxics(client, async (scope) => (await scope.add('live-sim', RESET), 'done')),
    ).resolves.toBe('done');

    server.script(json(200, RESET_STATE), noContent, json(200, LIVE));
    const bodyError = new Error('experiment failed');
    await expect(
      withToxics(client, async (scope) => {
        await scope.add('live-sim', RESET);
        throw bodyError;
      }),
    ).rejects.toBe(bodyError);
    expect(server.requests.filter((r) => r.method === 'DELETE')).toHaveLength(2);
  });

  test('withToxics reports both errors when the body and the cleanup fail', async () => {
    server.script(json(200, RESET_STATE), json(500, 'no'), json(200, LIVE));
    const error = await withToxics(client, async (scope) => {
      await scope.add('live-sim', RESET);
      throw new Error('experiment failed');
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors.map(String)).toEqual([
      'Error: experiment failed',
      expect.stringContaining('Toxic cleanup failed'),
    ]);
  });

  test('a cleanup failure after a body that succeeded is thrown', async () => {
    server.script(json(200, RESET_STATE), noContent, json(200, { ...LIVE, toxics: [RESET_STATE] }));
    await expect(withToxics(client, async (scope) => scope.add('live-sim', RESET))).rejects.toThrow(
      ToxicGuardError,
    );
  });

  test('a scope takes a proxy down and brings it back up, and cleanup brings up one it left down', async () => {
    server.script(
      json(200, { ...LIVE, enabled: false }), // disable
      json(200, LIVE), // enable
      json(200, { ...LIVE, enabled: false }), // disable again
      json(200, LIVE), // cleanup: enable
      json(200, LIVE), // cleanup: check
    );
    const scope = new ToxicScope(client);
    await scope.disableProxy('live-sim');
    await scope.enableProxy('live-sim');
    await expect(scope.enableProxy('live-sim')).rejects.toThrow(/was not taken down here/);
    await scope.disableProxy('live-sim');
    await scope.cleanup();
    expect(server.requests.map((r) => [r.method, r.url, r.body])).toEqual([
      ['POST', '/proxies/live-sim', '{"enabled":false}'],
      ['POST', '/proxies/live-sim', '{"enabled":true}'],
      ['POST', '/proxies/live-sim', '{"enabled":false}'],
      ['POST', '/proxies/live-sim', '{"enabled":true}'],
      ['GET', '/proxies/live-sim', ''],
    ]);
  });

  test('cleanup fails when a proxy stays down or cannot be enabled', async () => {
    server.script(
      json(200, { ...LIVE, enabled: false }),
      json(500, { error: 'boom' }), // cleanup: enable fails
      json(200, { ...LIVE, enabled: false }), // cleanup: still down
    );
    const scope = new ToxicScope(client);
    await scope.disableProxy('live-sim');
    const error = await scope.cleanup().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ToxicGuardError);
    expect(String(error)).toContain('live-sim could not be enabled');
    expect(String(error)).toContain('proxy live-sim is still disabled');
  });
});
