import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Snapshot } from '../../src/domain/state';
import { toYaml, validScenarioData } from '../helpers/fixtures';
import { FULL_MATCH, startServer, VOTE_003 } from '../helpers/server';
import type { TestServer } from '../helpers/server';

interface ErrorBody {
  error: string;
  details?: { path: string; message: string }[];
}

describe('public HTTP API', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer({ scenario: VOTE_003, control: false });
  });

  afterAll(async () => {
    await server.close();
  });

  test('GET /health', async () => {
    expect(await server.get('/health')).toEqual({ status: 200, body: { status: 'ok' } });
  });

  test('GET /time', async () => {
    expect(await server.get('/time')).toEqual({
      status: 200,
      body: { virtual_ms: 0, running: false, mode: 'manual' },
    });
  });

  test('R-02: reading the snapshot before the show starts does not emit the t+0 events', async () => {
    await server.get('/snapshot');
    const snapshot = await server.get<Snapshot>('/snapshot');
    expect(snapshot.body).toMatchObject({ last_seq: 0, ad_break: { active: true } });
  });

  test('GET /flags', async () => {
    expect(await server.get('/flags')).toEqual({ status: 200, body: { 'polls.enabled': true } });
  });

  test('an unknown route is a JSON 404', async () => {
    expect(await server.get('/nope')).toEqual({
      status: 404,
      body: { error: 'not found', details: { method: 'GET', url: '/nope' } },
    });
  });

  test.each([
    ['POST', '/control/load'],
    ['POST', '/control/reset'],
    ['POST', '/control/start'],
    ['POST', '/control/pause'],
    ['POST', '/control/advance'],
    ['PUT', '/control/flags/polls.enabled'],
    ['POST', '/control/inject/duplicate'],
    ['POST', '/control/inject/disconnect'],
    ['GET', '/control/log'],
  ])('control route %s %s is 404 when LIVE_SIM_CONTROL is not 1', async (method, route) => {
    const response =
      method === 'GET' ? await server.get(route) : await server.raw(method, route, '{}');
    expect(response.status).toBe(404);
  });
});

describe('control API', () => {
  let server: TestServer;
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'live-sim-'));
    for (const name of [VOTE_003, FULL_MATCH]) {
      writeFileSync(path.join(dir, `${name}.yaml`), toYaml({ ...validScenarioData(), name }));
    }
    server = await startServer({ scenario: VOTE_003, scenariosDir: dir });
  });

  afterEach(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('start runs the show from t+0 and pause stops it', async () => {
    const started = await server.post<{ running: boolean; emitted: unknown[] }>('/control/start');
    expect(started.body).toMatchObject({ running: true, virtual_ms: 0 });
    expect(started.body.emitted).toHaveLength(2);
    const paused = await server.post('/control/pause', {});
    expect(paused.body).toMatchObject({ running: false, emitted: [] });
  });

  test('advance returns the new time and every emitted event in seq order', async () => {
    const response = await server.post('/control/advance', { ms: 30_000 });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      virtual_ms: 30_000,
      arrival: 'as_emitted',
      emitted: [{ seq: 1 }, { seq: 2 }, { seq: 3, type: 'poll_close' }],
    });
  });

  test('GET /control/log returns the full event log', async () => {
    await server.post('/control/advance', { ms: 30_000 });
    const log = await server.get<{ events: { id: string }[] }>('/control/log');
    expect(log.body.events.map((e) => e.id)).toEqual(['evt-0001', 'evt-0002', 'evt-0003']);
  });

  test('load switches scenario and starts just before t+0', async () => {
    await server.post('/control/advance', { ms: 0 });
    const response = await server.post<{ scenario: string; snapshot: Snapshot }>('/control/load', {
      scenario: `${FULL_MATCH}.yaml`,
    });
    expect(response.status).toBe(200);
    expect(response.body.scenario).toBe(FULL_MATCH);
    expect(response.body.snapshot.last_seq).toBe(0);
  });

  test('reset rewinds the current scenario', async () => {
    await server.post('/control/advance', { ms: 30_000 });
    const response = await server.post<{ snapshot: Snapshot }>('/control/reset');
    expect(response.body.snapshot).toMatchObject({ virtual_ms: 0, last_seq: 0 });
    expect((await server.get<{ events: unknown[] }>('/control/log')).body.events).toEqual([]);
  });

  test('loading a scenario that does not exist is 404', async () => {
    const response = await server.post<ErrorBody>('/control/load', { scenario: 'no-such-match' });
    expect(response.status).toBe(404);
    expect(response.body.error).toBe('scenario not found: no-such-match');
  });

  test('loading an invalid scenario file is 422 with the file name and the bad fields', async () => {
    writeFileSync(
      path.join(dir, 'broken.yaml'),
      toYaml({ ...validScenarioData(), timeline: [{ at: -5, type: 'ad_break_end' }] }),
    );
    const response = await server.post<ErrorBody>('/control/load', { scenario: 'broken' });
    expect(response.status).toBe(422);
    expect(response.body.error).toBe('invalid scenario file broken.yaml');
    expect(response.body.details).toEqual([
      { path: 'timeline[0].at', message: expect.stringMatching(/>=0/) },
    ]);
  });

  test('R-06: changing an undeclared flag is 404 and lists the known flags', async () => {
    const response = await server.put<ErrorBody>('/control/flags/polls.enabeld', {
      enabled: false,
    });
    expect(response).toEqual({
      status: 404,
      body: { error: 'unknown flag polls.enabeld', details: { known: ['polls.enabled'] } },
    });
  });

  test('R-04: duplicating an event that was never emitted is 404', async () => {
    const response = await server.post<ErrorBody>('/control/inject/duplicate', {
      event_id: 'evt-0001',
    });
    expect(response).toEqual({ status: 404, body: { error: 'no emitted event evt-0001' } });
  });

  test.each([
    ['POST', '/control/advance', { ms: -1 }, 'ms'],
    ['POST', '/control/advance', { ms: 1.5 }, 'ms'],
    ['POST', '/control/advance', { ms: 86_400_001 }, 'ms'],
    ['POST', '/control/advance', {}, 'ms'],
    ['POST', '/control/advance', { ms: 1, arrival: 'shuffled' }, 'arrival'],
    ['POST', '/control/advance', { ms: 1, speed: 2 }, '(root)'],
    ['POST', '/control/load', { scenario: '../secrets' }, 'scenario'],
    ['POST', '/control/load', {}, 'scenario'],
    ['PUT', '/control/flags/polls.enabled', { enabled: 'no' }, 'enabled'],
    ['PUT', '/control/flags/polls.enabled', undefined, '(root)'],
    ['PUT', '/control/flags/Polls', { enabled: true }, 'name'],
    ['POST', '/control/inject/duplicate', { event_id: '2' }, 'event_id'],
    ['POST', '/control/reset', { hard: true }, '(root)'],
    ['POST', '/control/start', { at: 5 }, '(root)'],
    ['POST', '/control/pause', [], '(root)'],
    ['POST', '/control/inject/disconnect', { code: 1 }, '(root)'],
  ])('%s %s with %j is 400 with details for %s', async (method, route, body, field) => {
    const response =
      method === 'PUT'
        ? await server.put<ErrorBody>(route, body)
        : await server.post<ErrorBody>(route, body);
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/^invalid /);
    expect(response.body.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: field, message: expect.any(String) }),
      ]),
    );
  });

  test('a body that is not valid JSON is 400', async () => {
    const response = await server.raw('POST', '/control/advance', '{"ms":');
    expect(response).toEqual({ status: 400, body: { error: 'request body is not valid JSON' } });
  });

  test('a bodyless POST sent with a form content type (Windows PowerShell 5.1 Invoke-RestMethod) is accepted', async () => {
    const response = await fetch(`${server.baseUrl}/control/reset`, {
      method: 'POST',
      body: '',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(response.status).toBe(200);
  });

  test('a non-empty form body is 415: the control API takes JSON only', async () => {
    const response = await fetch(`${server.baseUrl}/control/advance`, {
      method: 'POST',
      body: 'ms=5',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({
      error: 'send a JSON body with content-type application/json',
    });
  });

  test('a plain-text body is 400, not JSON', async () => {
    const response = await fetch(`${server.baseUrl}/control/advance`, {
      method: 'POST',
      body: 'ms=5',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid body' });
  });

  test('a media type with no parser is 415 with a JSON error', async () => {
    const response = await fetch(`${server.baseUrl}/control/advance`, {
      method: 'POST',
      body: '<ms>5</ms>',
      headers: { 'content-type': 'application/xml' },
    });
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({
      error: expect.any(String),
      details: { code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE' },
    });
  });
});

describe('realtime mode', () => {
  test('the show starts at once and follows the (fake) wall clock times the rate', async () => {
    const wall = { now: 0 };
    const server = await startServer({
      scenario: VOTE_003,
      clock: 'realtime',
      rate: 10,
      timeSource: () => wall.now,
    });
    try {
      expect((await server.get('/time')).body).toEqual({
        virtual_ms: 0,
        running: true,
        mode: 'realtime',
      });
      wall.now = 2_500; // 25 virtual seconds
      expect((await server.get<Snapshot>('/snapshot')).body).toMatchObject({
        virtual_ms: 25_000,
        last_seq: 2,
        poll: { state: 'open' },
      });
    } finally {
      await server.close();
    }
  });

  test('due events are pushed to sockets without any request', async () => {
    const wall = { now: 0 };
    const server = await startServer({
      scenario: VOTE_003,
      clock: 'realtime',
      rate: 1,
      timeSource: () => wall.now,
    });
    try {
      const client = await server.connect();
      // The t+0 entries were emitted when the show started, so they are in the snapshot.
      expect((await client.waitForSnapshot()).last_seq).toBe(2);
      wall.now = 30_000;
      const [event] = await client.waitForEvents(1); // pushed by the server's own ticker
      expect(event).toMatchObject({ seq: 3, at: 30_000, type: 'poll_close' });
    } finally {
      await server.close();
    }
  });
});
