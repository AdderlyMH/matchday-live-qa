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
    expect(await server.get('/flags')).toEqual({
      status: 200,
      body: { 'polls.enabled': true, 'overlay.v2': false },
    });
  });

  test('GET /polls/:id returns the poll configuration even with the control API off', async () => {
    expect(await server.get('/polls/poll-1')).toEqual({
      status: 200,
      body: {
        id: 'poll-1',
        question: 'Who will score next?',
        options: [
          { id: 'option-a', label: 'Lumen Bay Lanterns' },
          { id: 'option-b', label: 'Ironvale Foxes' },
          { id: 'option-c', label: 'No more goals' },
        ],
        duration_ms: 30000,
        run: 1,
        state: 'not_open',
        opened_at_ms: null,
        closed_at_ms: null,
        opened_seq: null,
        closed_seq: null,
      },
    });
  });

  test('R-01: GET /polls lists every declared poll configuration with the control API off', async () => {
    expect(await server.get('/polls')).toEqual({
      status: 200,
      body: {
        polls: [
          {
            id: 'poll-1',
            question: 'Who will score next?',
            options: [
              { id: 'option-a', label: 'Lumen Bay Lanterns' },
              { id: 'option-b', label: 'Ironvale Foxes' },
              { id: 'option-c', label: 'No more goals' },
            ],
            duration_ms: 30000,
          },
        ],
      },
    });
  });

  test('GET /polls/:id for a poll the scenario does not declare is 404', async () => {
    expect(await server.get('/polls/poll-9')).toEqual({
      status: 404,
      body: { error: 'unknown poll poll-9' },
    });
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

  test('GET /polls/:id follows the loaded scenario when the control API is on', async () => {
    await server.post('/control/load', { scenario: FULL_MATCH });
    // The temp scenarios here all declare poll-1 only.
    expect((await server.get('/polls/poll-1')).status).toBe(200);
    expect((await server.get('/polls/poll-half-time')).status).toBe(404);
  });

  test('R-01: GET /polls follows the loaded scenario', async () => {
    const noPolls = validScenarioData();
    delete noPolls.polls;
    writeFileSync(
      path.join(dir, 'no-polls.yaml'),
      toYaml({ ...noPolls, name: 'no-polls', timeline: [{ at: 0, type: 'match_start' }] }),
    );
    expect((await server.post('/control/load', { scenario: 'no-polls' })).status).toBe(200);
    expect(await server.get('/polls')).toEqual({ status: 200, body: { polls: [] } });
    await server.post('/control/load', { scenario: VOTE_003 });
    expect((await server.get<{ polls: { id: string }[] }>('/polls')).body.polls).toEqual([
      expect.objectContaining({ id: 'poll-1' }),
    ]);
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

  test('GET /control/log returns the run and its full event log', async () => {
    await server.post('/control/advance', { ms: 30_000 });
    const log = await server.get<{ run: number; events: { id: string }[] }>('/control/log');
    expect(log.body.run).toBe(1);
    expect(log.body.events.map((e) => e.id)).toEqual(['evt-0001', 'evt-0002', 'evt-0003']);
  });

  test('R-02: GET /polls/:id state follows the current run: not_open, open, closed, then not_open after a reset', async () => {
    type PollStatus = {
      run: number;
      state: string;
      opened_at_ms: number | null;
      closed_at_ms: number | null;
      opened_seq: number | null;
      closed_seq: number | null;
    };
    const status = async () => (await server.get<PollStatus>('/polls/poll-1')).body;

    expect(await status()).toMatchObject({ run: 1, state: 'not_open', opened_seq: null });
    await server.post('/control/advance', { ms: 0 });
    expect(await status()).toMatchObject({
      state: 'open',
      opened_at_ms: 0,
      opened_seq: 2,
      closed_at_ms: null,
      closed_seq: null,
    });
    await server.post('/control/advance', { ms: 30_000 });
    expect(await status()).toMatchObject({
      state: 'closed',
      opened_at_ms: 0,
      closed_at_ms: 30_000,
      opened_seq: 2,
      closed_seq: 3,
    });
    await server.post('/control/reset');
    expect(await status()).toMatchObject({ run: 2, state: 'not_open', closed_at_ms: null });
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
    expect(response.body.snapshot).toMatchObject({ run: 2, virtual_ms: 0, last_seq: 0 });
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

  describe('R-07: load with initial flag values (migration parity runs a scenario with a flag on)', () => {
    beforeEach(() => {
      writeFileSync(
        path.join(dir, 'two-flags.yaml'),
        toYaml({
          ...validScenarioData(),
          name: 'two-flags',
          flags: { 'polls.enabled': true, 'overlay.v2': false },
        }),
      );
    });

    test('the given flags replace the declared ones at t+0, with no flag_change event', async () => {
      const response = await server.post<{ snapshot: Snapshot }>('/control/load', {
        scenario: 'two-flags',
        flags: { 'overlay.v2': true },
      });
      expect(response.status).toBe(200);
      expect(response.body.snapshot).toMatchObject({
        last_seq: 0,
        flags: { 'polls.enabled': true, 'overlay.v2': true },
      });
      expect((await server.get('/flags')).body).toEqual({
        'polls.enabled': true,
        'overlay.v2': true,
      });
      expect((await server.get<{ events: unknown[] }>('/control/log')).body.events).toEqual([]);
      // The timeline is unchanged: the first event is still seq 1.
      const advanced = await server.post<{ emitted: { seq: number; type: string }[] }>(
        '/control/advance',
        { ms: 0 },
      );
      expect(advanced.body.emitted[0]).toMatchObject({ seq: 1, type: 'ad_break_end' });
    });

    test('a flag set at load can still be flipped mid-show', async () => {
      await server.post('/control/load', { scenario: 'two-flags', flags: { 'overlay.v2': true } });
      const flipped = await server.put<{ event: { type: string; payload: unknown } }>(
        '/control/flags/overlay.v2',
        { enabled: false },
      );
      expect(flipped.body.event).toMatchObject({
        type: 'flag_change',
        payload: { name: 'overlay.v2', enabled: false },
      });
    });

    test('reset keeps the values given at load; a load without flags uses the file again', async () => {
      await server.post('/control/load', { scenario: 'two-flags', flags: { 'overlay.v2': true } });
      const reset = await server.post<{ snapshot: Snapshot }>('/control/reset');
      expect(reset.body.snapshot.flags).toEqual({ 'polls.enabled': true, 'overlay.v2': true });
      const plain = await server.post<{ snapshot: Snapshot }>('/control/load', {
        scenario: 'two-flags',
      });
      expect(plain.body.snapshot.flags).toEqual({ 'polls.enabled': true, 'overlay.v2': false });
    });

    test('a flag the scenario does not declare is 404, lists the known flags and loads nothing', async () => {
      const before = await server.get<{ run: number }>('/control/log');
      const response = await server.post<ErrorBody>('/control/load', {
        scenario: 'two-flags',
        flags: { 'overlay.v3': true },
      });
      expect(response).toEqual({
        status: 404,
        body: {
          error: 'unknown flag overlay.v3',
          details: { known: ['overlay.v2', 'polls.enabled'] },
        },
      });
      expect((await server.get<{ run: number }>('/control/log')).body.run).toBe(before.body.run);
    });

    test.each([
      [{ 'overlay.v2': 'yes' }, 'flags["overlay.v2"]'],
      [{ 'Overlay V2': true }, 'flags["Overlay V2"]'],
    ])('flags %j is 400 with details for %s', async (flags, field) => {
      const response = await server.post<ErrorBody>('/control/load', {
        scenario: 'two-flags',
        flags,
      });
      expect(response.status).toBe(400);
      expect(response.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: field })]),
      );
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
