import { LiveProtocolClient } from '../src/protocol/live-protocol-client';
import { WaitTimeoutError } from '../src/protocol/observable';
import { FakeWsServer, send } from './support/fakes';
import { event, liveEvent, resumed, snapshot } from './support/live-fixtures';

let server: FakeWsServer;
let client: LiveProtocolClient;

beforeEach(async () => {
  server = await FakeWsServer.start();
});

afterEach(async () => {
  client?.stop();
  await server.close();
});

const BOUND = { timeoutMs: 5_000 };

function manualClient(): LiveProtocolClient {
  client = new LiveProtocolClient({ url: server.url, reconnect: 'manual' });
  return client;
}

describe('LiveProtocolClient: first connection', () => {
  test('connects without a query, starts from the snapshot and applies events in seq order', async () => {
    server.handle(({ socket }) => {
      send(socket, snapshot(3, 2));
      send(socket, event(3));
      send(socket, event(4));
    });
    const c = manualClient();
    c.connect();
    await c.waitFor(() => c.appliedSeq === 4, { ...BOUND, what: 'seq 4' });

    expect(server.last().url).toBe('/live');
    expect(c.run).toBe(3);
    expect(c.baseSeq).toBe(2);
    expect(c.events).toEqual([liveEvent(3), liveEvent(4)]);
    expect(c.connected).toBe(true);
    expect(c.connections[0]).toMatchObject({
      index: 0,
      resume: null,
      first: 'snapshot',
      messages: 3,
    });
    expect(c.records.map((r) => [r.order, r.connection, r.type, r.seq, r.outcome])).toEqual([
      [1, 0, 'snapshot', null, 'start'],
      [2, 0, 'event', 3, 'applied'],
      [3, 0, 'event', 4, 'applied'],
    ]);
    expect(c.records.every((r) => r.bytes > 0 && r.atMs >= 0)).toBe(true);
    expect(c.violations).toEqual([]);
  });

  test('counts a duplicate (same id and seq) without applying it', async () => {
    server.handle(({ socket }) => {
      send(socket, snapshot(1, 0));
      send(socket, event(1));
      send(socket, event(1));
      send(socket, event(2));
    });
    const c = manualClient();
    c.connect();
    await c.waitFor(() => c.appliedSeq === 2, { ...BOUND, what: 'seq 2' });
    expect(c.duplicates).toBe(1);
    expect(c.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(c.records[2]).toMatchObject({ seq: 1, outcome: 'duplicate' });
    expect(c.violations).toEqual([]);
  });

  test('a gap, an id that does not match its seq, and events before the first message are violations, never applied', async () => {
    server.handle(({ socket }) => {
      send(socket, event(1)); // before the snapshot
      send(socket, snapshot(1, 0));
      send(socket, event(1));
      send(socket, event(1, 'evt-9999')); // seq 1 again, another id
      send(socket, event(3)); // gap: 2 is missing
      send(socket, snapshot(1, 0)); // a second snapshot
      send(socket, resumed(1, 0)); // resumed after the first message
    });
    const c = manualClient();
    c.connect();
    await c.waitFor(() => c.records.length === 7, { ...BOUND, what: 'seven messages' });
    expect(c.appliedSeq).toBe(1);
    expect(c.events).toEqual([liveEvent(1)]);
    expect(c.violations).toEqual([
      'connection 0: event seq 1 before snapshot or resumed',
      'connection 0: seq 1 came as evt-9999, applied as evt-0001',
      'connection 0: gap: seq 3 after 1',
      'connection 0: snapshot after the first message',
      'connection 0: resumed after the first message',
    ]);
    expect(c.duplicates).toBe(0);
  });

  test('invalid JSON and messages live-sim would never send are recorded as invalid and not applied', async () => {
    server.handle(({ socket }) => {
      send(socket, snapshot(1, 0));
      send(socket, '{"type":"event","event":{"id":"evt-0001","se'); // cut
      send(socket, { ...event(1), extra: true }); // not exactly live-sim's message
      send(socket, { type: 'party' });
      send(socket, 42);
      send(socket, event(1));
    });
    const c = manualClient();
    c.connect();
    await c.waitFor(() => c.appliedSeq === 1, { ...BOUND, what: 'seq 1' });
    expect(c.records.map((r) => r.outcome)).toEqual([
      'start',
      'invalid',
      'invalid',
      'invalid',
      'invalid',
      'applied',
    ]);
    expect(c.records[1]?.detail).toContain('{"type":"event"');
    expect(c.records[2]?.type).toBe('event');
    expect(c.records[3]?.type).toBe('party');
    expect(c.records[4]?.type).toBeNull();
    expect(c.violations).toHaveLength(4);
    expect(c.violations[0]).toMatch(/invalid JSON/);
    expect(c.violations[1]).toMatch(/not a live-sim message/);
  });

  test('a reset snapshot or resumed on a fresh connection is a violation', async () => {
    server.handle(({ socket }) => {
      send(socket, server.connections.length === 1 ? snapshot(1, 0, true) : resumed(1, 0));
    });
    const c = manualClient();
    c.connect();
    await c.waitFor(() => c.records.length === 1, { ...BOUND, what: 'the first message' });
    expect(c.violations).toEqual(['connection 0: reset snapshot on a fresh connection']);
    c.drop();
    await c.waitFor(() => !c.connected && c.lastConnection?.closeCode !== null, {
      ...BOUND,
      what: 'the drop',
    });
    c.connect();
    await c.waitFor(() => c.records.length === 2, { ...BOUND, what: 'the second message' });
    expect(c.violations[1]).toBe('connection 1: resumed on a fresh connection');
  });
});

describe('LiveProtocolClient: resume protocol', () => {
  test('after a drop it resumes with since and run, keeps its state and applies only newer events', async () => {
    server.handle(({ socket, url }) => {
      if (url === '/live') {
        send(socket, snapshot(2, 0));
        send(socket, event(1));
        send(socket, event(2));
      } else {
        send(socket, resumed(2, 2));
        send(socket, event(3));
      }
    });
    const c = new LiveProtocolClient({ url: server.url, reconnect: { initialMs: 1, maxMs: 5 } });
    client = c;
    c.connect();
    await c.waitFor(() => c.appliedSeq === 2, { ...BOUND, what: 'seq 2' });
    server.last().socket.terminate(); // like a network failure: close 1006
    await c.waitFor(() => c.appliedSeq === 3, { ...BOUND, what: 'the resume' });

    expect(server.connections.map((x) => x.url)).toEqual(['/live', '/live?since=2&run=2']);
    expect(c.connections[0]?.closeCode).toBe(1006);
    expect(c.connections[1]).toMatchObject({ resume: { since: 2, run: 2 }, first: 'resumed' });
    expect(c.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(c.resumes).toBe(1);
    expect(c.violations).toEqual([]);
  });

  test('a replay of events it already has counts as duplicates (nothing at or below since may come again)', async () => {
    server.handle(({ socket, url }) => {
      if (url === '/live') {
        send(socket, snapshot(1, 0));
        send(socket, event(1));
      } else {
        send(socket, resumed(1, 1));
        send(socket, event(1));
        send(socket, event(2));
      }
    });
    const c = manualClient();
    c.connect();
    await c.waitFor(() => c.appliedSeq === 1, { ...BOUND, what: 'seq 1' });
    c.drop();
    await c.waitFor(() => c.lastConnection?.closeCode !== null, { ...BOUND, what: 'the drop' });
    c.connect();
    await c.waitFor(() => c.appliedSeq === 2, { ...BOUND, what: 'seq 2' });
    expect(c.duplicates).toBe(1);
  });

  test('a reset snapshot on a resume drops the state and starts again from it', async () => {
    server.handle(({ socket, url }) => {
      if (url === '/live') {
        send(socket, snapshot(1, 0));
        send(socket, event(1));
        send(socket, event(2));
      } else {
        send(socket, snapshot(2, 5, true));
        send(socket, event(6));
      }
    });
    const c = manualClient();
    c.connect();
    await c.waitFor(() => c.appliedSeq === 2, { ...BOUND, what: 'seq 2' });
    c.drop();
    await c.waitFor(() => c.lastConnection?.closeCode !== null, { ...BOUND, what: 'the drop' });
    expect(server.connections).toHaveLength(1); // manual: no reconnect on its own
    c.connect();
    await c.waitFor(() => c.appliedSeq === 6, { ...BOUND, what: 'seq 6' });
    expect(c.lastConnection).toMatchObject({ resume: { since: 2, run: 1 }, first: 'reset' });
    expect(c).toMatchObject({ run: 2, baseSeq: 5, resets: 1, resumes: 0 });
    expect(c.events).toEqual([liveEvent(6)]);
  });

  test('a snapshot without reset on a resume, and resumed for another run or seq, are violations', async () => {
    const answers = [resumed(1, 0), snapshot(1, 0), resumed(7, 1), resumed(1, 0)];
    server.handle(({ socket }) => {
      const first = answers[server.connections.length - 1];
      send(socket, first === answers[0] ? snapshot(1, 0) : first);
      if (server.connections.length === 1) send(socket, event(1));
    });
    const c = manualClient();
    c.connect();
    await c.waitFor(() => c.appliedSeq === 1, { ...BOUND, what: 'seq 1' });
    for (let i = 2; i <= 4; i += 1) {
      c.drop();
      await c.waitFor(() => c.lastConnection?.closeCode !== null, {
        ...BOUND,
        what: `drop ${i - 1}`,
      });
      c.connect();
      await c.waitFor(() => c.violations.length === i - 1, {
        ...BOUND,
        what: `violation ${i - 1}`,
      });
    }
    expect(c.violations).toEqual([
      'connection 1: snapshot without reset on a resume',
      'connection 2: resumed run 7 from 1, asked run 1 since 1',
      'connection 3: resumed run 1 from 0, asked run 1 since 1',
    ]);
  });

  test('close code 4001 (a new run) reconnects fresh, without since, at once', async () => {
    server.handle(({ socket }) => {
      send(socket, snapshot(server.connections.length, 0));
      if (server.connections.length === 1) socket.close(4001, 'new run');
    });
    const c = new LiveProtocolClient({
      url: server.url,
      reconnect: { initialMs: 10_000, maxMs: 10_000 },
    });
    client = c;
    c.connect();
    await c.waitFor(() => c.run === 2, { ...BOUND, what: 'the new run' });
    expect(server.connections.map((x) => x.url)).toEqual(['/live', '/live']);
    expect(c.connections[0]?.closeCode).toBe(4001);
  });

  test('keeps trying with backoff while connections fail, and records each failed attempt', async () => {
    server.handle(({ socket }) => {
      if (server.connections.length < 3) socket.terminate();
      else send(socket, snapshot(1, 0));
    });
    const c = new LiveProtocolClient({ url: server.url, reconnect: { initialMs: 1, maxMs: 4 } });
    client = c;
    c.connect();
    await c.waitFor(() => c.connected, { ...BOUND, what: 'a connection that holds' });
    expect(c.connections.map((x) => x.closeCode)).toEqual([1006, 1006, null]);
  });
});

describe('LiveProtocolClient: lifecycle', () => {
  test('connect twice or after stop throws; stop closes and records the close', async () => {
    server.handle(({ socket }) => send(socket, snapshot(1, 0)));
    const c = manualClient();
    c.connect();
    expect(() => c.connect()).toThrow(/already connected/);
    await c.waitFor(() => c.connected, { ...BOUND, what: 'connected' });
    c.stop();
    expect(c.lastConnection?.closeCode).toBe(1000);
    expect(c.connected).toBe(false);
    expect(() => c.connect()).toThrow(/stopped/);
  });

  test('a connection error is recorded on the connection', async () => {
    const closed = await FakeWsServer.start();
    const url = closed.url;
    await closed.close();
    client = new LiveProtocolClient({ url, reconnect: 'manual' });
    client.connect();
    await client.waitFor(() => client.lastConnection?.closeCode !== null, {
      ...BOUND,
      what: 'the refusal',
    });
    expect(client.lastConnection?.error).toBe('ECONNREFUSED');
  });

  test('waitFor rejects at its bound with the state in the message', async () => {
    const c = manualClient();
    await expect(c.waitFor(() => false, { timeoutMs: 20, what: 'never' })).rejects.toThrow(
      WaitTimeoutError,
    );
    await expect(c.waitFor(() => false, { timeoutMs: 20, what: 'never' })).rejects.toThrow(
      /timed out after 20 ms waiting for never\nrun=null applied=0/,
    );
  });
});
