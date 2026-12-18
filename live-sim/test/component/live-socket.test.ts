import type { Snapshot } from '../../src/domain/state';
import { UpgradeRejectedError } from '../helpers/live-client';
import { FULL_MATCH, startServer, VOTE_003 } from '../helpers/server';
import type { TestServer } from '../helpers/server';

/** Component tests: a real live-sim on a random port, real WebSocket clients (ws). */
describe('GET /live', () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await startServer({ scenario: VOTE_003 });
  });

  afterEach(async () => {
    await server.close();
  });

  test('R-01: same-tick ad_break_end then poll_open arrive in listed order, with consecutive seq at the same virtual_ms', async () => {
    const client = await server.connect();
    await client.waitForSnapshot();

    await server.post('/control/advance', { ms: 0 });
    const [first, second] = await client.waitForEvents(2);

    expect(first).toMatchObject({ id: 'evt-0001', seq: 1, at: 0, type: 'ad_break_end' });
    expect(second).toMatchObject({
      id: 'evt-0002',
      seq: 2,
      at: 0,
      type: 'poll_open',
      payload: { poll_id: 'poll-1' },
    });
  });

  test('R-02: a client that joins before t+0 sees the ad break that started at t-30000ms', async () => {
    const client = await server.connect();
    const snapshot = await client.waitForSnapshot();
    expect(snapshot).toMatchObject({
      virtual_ms: 0,
      last_seq: 0,
      ad_break: { active: true, started_at_ms: -30000 },
      poll: { state: 'none' },
      match: { score: { home: 1, away: 0 }, period: 'half_time' },
    });
  });

  test('R-02: a client joining mid-event gets a snapshot with the ad break over and the poll open, then only new events', async () => {
    await server.post('/control/advance', { ms: 0 });
    await server.post('/control/advance', { ms: 12_000 });

    const late = await server.connect();
    const snapshot = await late.waitForSnapshot();
    expect(snapshot).toMatchObject({
      virtual_ms: 12_000,
      last_seq: 2,
      ad_break: { active: false, started_at_ms: null },
      poll: { id: 'poll-1', state: 'open', opened_at_ms: 0, closes_at_ms: 30_000 },
    });
    expect(snapshot.poll.options.map((o) => o.id)).toEqual(['option-a', 'option-b', 'option-c']);

    await server.post('/control/advance', { ms: 18_000 });
    await late.waitForEvents(1);
    expect(late.events().map((e) => [e.seq, e.type])).toEqual([[3, 'poll_close']]);
  });

  test('R-02: a client joining in the second half gets the score, period and running match clock', async () => {
    await server.post('/control/load', { scenario: FULL_MATCH });
    await server.post('/control/advance', { ms: 5_000_000 });

    const client = await server.connect();
    const snapshot = await client.waitForSnapshot();
    expect(snapshot.match).toMatchObject({
      score: { home: 1, away: 1 },
      period: 'second_half',
      // 45:00 at the restart (3600000) plus 1400000 ms of play.
      match_clock_ms: 2_700_000 + 1_400_000,
    });
    expect(snapshot.poll).toMatchObject({ id: 'poll-half-time', state: 'closed' });
    expect(snapshot.ad_break.active).toBe(false);
  });

  test('R-02: the snapshot equals GET /snapshot at the same moment', async () => {
    await server.post('/control/advance', { ms: 0 });
    const client = await server.connect();
    const viaSocket = await client.waitForSnapshot();
    const viaHttp = await server.get<Snapshot>('/snapshot');
    expect(viaSocket).toEqual(viaHttp.body);
  });

  test('R-02, R-03: resume with since sends resumed, no snapshot, and no events at or below since', async () => {
    await server.post('/control/advance', { ms: 0 }); // seq 1, 2
    await server.put('/control/flags/polls.enabled', { enabled: false }); // seq 3

    const resumed = await server.connect('?since=1&run=1');
    await resumed.waitForEvents(2);
    await server.post('/control/advance', { ms: 30_000 }); // seq 4
    await resumed.waitForEvents(3);

    expect(resumed.messages[0]).toEqual({ type: 'resumed', from_seq: 1, run: 1 });
    expect(resumed.snapshots()).toEqual([]);
    expect(resumed.events().map((e) => e.seq)).toEqual([2, 3, 4]);
  });

  test('R-03: since equal to the last seq resumes with nothing to replay', async () => {
    await server.post('/control/advance', { ms: 0 });
    const resumed = await server.connect('?since=2&run=1');
    await server.post('/control/advance', { ms: 30_000 });
    await resumed.waitForEvents(1);
    expect(resumed.messages).toEqual([
      { type: 'resumed', from_seq: 2, run: 1 },
      { type: 'event', event: expect.objectContaining({ seq: 3, type: 'poll_close' }) },
    ]);
  });

  test('R-03: since=0 before anything is emitted is a valid resume', async () => {
    const resumed = await server.connect('?since=0&run=1');
    await server.post('/control/advance', { ms: 0 });
    await resumed.waitForEvents(2);
    expect(resumed.messages[0]).toEqual({ type: 'resumed', from_seq: 0, run: 1 });
    expect(resumed.snapshots()).toEqual([]);
    expect(resumed.events().map((e) => e.seq)).toEqual([1, 2]);
  });

  test('R-02: since beyond the last seq in the same run gets a reset snapshot and no replay', async () => {
    await server.post('/control/advance', { ms: 0 }); // last_seq 2
    const stale = await server.connect('?since=99&run=1');
    await stale.waitForMessages(1);
    expect(stale.messages[0]).toEqual({
      type: 'snapshot',
      reset: true,
      snapshot: expect.objectContaining({
        run: 1,
        last_seq: 2,
        poll: expect.objectContaining({ state: 'open' }),
      }),
    });

    await server.post('/control/advance', { ms: 30_000 });
    await stale.waitForEvents(1);
    expect(stale.events().map((e) => e.seq)).toEqual([3]);
  });

  test('R-02: a client from run 1 reconnecting with a seq lower than the new last_seq gets a reset snapshot', async () => {
    await server.post('/control/advance', { ms: 30_000 }); // run 1: seq 1, 2, 3
    const reset = await server.post<{ snapshot: { run: number } }>('/control/reset');
    expect(reset.body.snapshot.run).toBe(2);
    await server.post('/control/advance', { ms: 30_000 }); // run 2: seq 1, 2, 3

    // seq 1 is below run 2's last_seq (3): without the run id this would look like a resume.
    const stale = await server.connect('?since=1&run=1');
    await stale.waitForMessages(1);
    expect(stale.messages[0]).toEqual({
      type: 'snapshot',
      reset: true,
      snapshot: expect.objectContaining({ run: 2, last_seq: 3 }),
    });
    expect(stale.events()).toEqual([]);
  });

  test('R-02: a run id from the future (another live-sim process) also gets a reset snapshot', async () => {
    const other = await server.connect('?since=0&run=7');
    await other.waitForMessages(1);
    expect(other.messages[0]).toMatchObject({
      type: 'snapshot',
      reset: true,
      snapshot: { run: 1 },
    });
  });

  test('R-02: the snapshot carries the run, which counts loads and resets', async () => {
    const first = await server.connect();
    expect((await first.waitForSnapshot()).run).toBe(1);
    await server.post('/control/load', { scenario: FULL_MATCH });
    await server.post('/control/reset');
    const third = await server.connect();
    expect((await third.waitForSnapshot()).run).toBe(3);
    expect((await server.get<{ run: number }>('/snapshot')).body.run).toBe(3);
  });

  test('R-02: without since the first message is a snapshot with no reset flag', async () => {
    const client = await server.connect();
    await client.waitForMessages(1);
    expect(client.messages[0]).toEqual({ type: 'snapshot', snapshot: expect.any(Object) });
  });

  test('R-03, R-04: resume is gap-free and duplicate-free while events keep arriving', async () => {
    const loaded = await server.post<{ snapshot: { run: number } }>('/control/load', {
      scenario: FULL_MATCH,
    });
    const run = loaded.body.snapshot.run;
    const seen: number[] = [];
    const lastSeen = () => seen.at(-1) ?? 0;
    const logLength = async () =>
      (await server.get<{ events: unknown[] }>('/control/log')).body.events.length;

    let client = await server.connect();
    await client.waitForSnapshot();

    // Each round: play on while connected, drop the socket, miss some events,
    // then resume while another advance races the reconnect.
    for (let round = 0; round < 6; round++) {
      await server.post('/control/advance', { ms: 600_000 });
      const total = await logLength();
      await client.until(
        () => (client.events().at(-1)?.seq ?? lastSeen()) >= total,
        `events up to seq ${total}`,
      );
      seen.push(...client.events().map((e) => e.seq));

      await server.post('/control/inject/disconnect');
      await client.closed;
      await server.post('/control/advance', { ms: 300_000 }); // missed while offline

      const since = lastSeen();
      const [next] = await Promise.all([
        server.connect(`?since=${since}&run=${run}`),
        server.post('/control/advance', { ms: 300_000 }),
      ]);
      client = next;
      await client.waitForMessages(1);
      expect(client.messages[0]).toEqual({ type: 'resumed', from_seq: since, run });
    }

    const total = await logLength();
    await client.until(() => (client.events().at(-1)?.seq ?? lastSeen()) >= total, `seq ${total}`);
    seen.push(...client.events().map((e) => e.seq));

    expect(total).toBe(11); // the whole match was played
    expect(seen).toEqual(Array.from({ length: total }, (_, i) => i + 1));
  });

  test('R-04: duplicate injection re-delivers the same id and seq to every connected socket', async () => {
    const a = await server.connect();
    const b = await server.connect();
    await server.post('/control/advance', { ms: 0 });
    await Promise.all([a.waitForEvents(2), b.waitForEvents(2)]);

    const response = await server.post<{ delivered_to: number }>('/control/inject/duplicate', {
      event_id: 'evt-0002',
    });
    expect(response).toEqual({ status: 200, body: expect.objectContaining({ delivered_to: 2 }) });

    for (const client of [a, b]) {
      const [, original, duplicate] = await client.waitForEvents(3);
      expect(duplicate).toEqual(original);
      expect(duplicate).toMatchObject({ id: 'evt-0002', seq: 2, type: 'poll_open' });
    }
    const log = await server.get<{ events: unknown[] }>('/control/log');
    expect(log.body.events).toHaveLength(2);
  });

  test('R-04: reversed_within_tick changes arrival order but not seq, and the snapshot stays seq-ordered', async () => {
    const client = await server.connect();
    await client.waitForSnapshot();

    const response = await server.post<{ emitted: { seq: number }[] }>('/control/advance', {
      ms: 0,
      arrival: 'reversed_within_tick',
    });
    expect(response.body.emitted.map((e) => e.seq)).toEqual([1, 2]);

    const arrived = await client.waitForEvents(2);
    expect(arrived.map((e) => [e.seq, e.type])).toEqual([
      [2, 'poll_open'],
      [1, 'ad_break_end'],
    ]);
    const snapshot = await server.get<Snapshot>('/snapshot');
    expect(snapshot.body).toMatchObject({
      last_seq: 2,
      ad_break: { active: false },
      poll: { state: 'open' },
    });
  });

  test('R-06: flag_change reaches connected clients and GET /flags', async () => {
    const client = await server.connect();
    await client.waitForSnapshot();

    const response = await server.put('/control/flags/polls.enabled', { enabled: false });
    expect(response.status).toBe(200);

    const [event] = await client.waitForEvents(1);
    expect(event).toMatchObject({
      seq: 1,
      at: 0,
      type: 'flag_change',
      payload: { name: 'polls.enabled', enabled: false },
    });
    expect((await server.get('/flags')).body).toEqual({
      'polls.enabled': false,
      'overlay.v2': false,
    });
  });

  test('R-06: a client that connects after a flag change gets the new value in its snapshot', async () => {
    await server.put('/control/flags/polls.enabled', { enabled: false });
    const client = await server.connect();
    expect((await client.waitForSnapshot()).flags).toEqual({
      'polls.enabled': false,
      'overlay.v2': false,
    });
  });

  test('R-03: inject/disconnect drops every socket, and a client can resume with since', async () => {
    const a = await server.connect();
    const b = await server.connect();
    await server.post('/control/advance', { ms: 0 });
    await a.waitForEvents(2);

    const response = await server.post('/control/inject/disconnect');
    expect(response).toEqual({ status: 200, body: { closed: 2 } });
    expect((await a.closed).code).toBe(1006);
    expect((await b.closed).code).toBe(1006);

    await server.post('/control/advance', { ms: 30_000 });
    const back = await server.connect(`?since=${a.events().at(-1)!.seq}&run=1`);
    await back.waitForEvents(1);
    expect(back.events().map((e) => e.type)).toEqual(['poll_close']);
  });

  test('loading or resetting a scenario closes sockets with code 4001, so clients start again without since', async () => {
    const client = await server.connect();
    await client.waitForSnapshot();
    await server.post('/control/reset');
    expect(await client.closed).toEqual({ code: 4001, reason: 'scenario reset' });
  });

  test.each([
    '?since=-1&run=1',
    '?since=abc&run=1',
    '?since=1.5&run=1',
    '?since=1',
    '?run=1',
    '?since=1&run=0',
    '?since=1&run=x',
    '?other=1',
  ])('rejects the upgrade with 400 for a bad query (%s)', async (query) => {
    await expect(server.connect(query)).rejects.toEqual(new UpgradeRejectedError(400));
  });
});
