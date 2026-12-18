import { TallyProtocolClient } from '../src/protocol/tally-protocol-client';
import { FakeWsServer, send } from './support/fakes';

let server: FakeWsServer;
let client: TallyProtocolClient | undefined;

beforeEach(async () => {
  server = await FakeWsServer.start();
});

afterEach(async () => {
  client?.stop();
  await server.close();
});

const BOUND = { timeoutMs: 5_000 };
const counts = (a: number, b: number) => ({ 'option-a': a, 'option-b': b });

test('applies the snapshot, poll states and tallies; drops a lower version; marks the final tally', async () => {
  server.handle(({ socket }) => {
    send(socket, {
      type: 'tally_snapshot',
      polls: [{ poll_id: 'poll-1', state: 'open', counts: counts(1, 0), total: 1, version: 1 }],
    });
    send(socket, { type: 'tally', poll_id: 'poll-1', counts: counts(2, 1), total: 3, version: 3 });
    send(socket, { type: 'tally', poll_id: 'poll-1', counts: counts(1, 1), total: 2, version: 2 }); // stale
    send(socket, { type: 'poll_state', poll_id: 'poll-1', state: 'closed', version: 3 });
    send(socket, {
      type: 'tally',
      poll_id: 'poll-1',
      counts: counts(2, 1),
      total: 3,
      version: 3,
      final: true,
    });
    send(socket, {
      type: 'tally',
      poll_id: 'poll-1',
      counts: counts(2, 1),
      total: 3,
      version: 3,
      extra: 1,
    }); // invalid
  });
  const c = new TallyProtocolClient({ url: server.url, reconnect: { initialMs: 1, maxMs: 2 } });
  client = c;
  c.start();
  await c.waitFor(() => c.records.length === 6, { ...BOUND, what: 'six messages' });
  expect(c.tally('poll-1')).toEqual({
    pollId: 'poll-1',
    state: 'closed',
    counts: counts(2, 1),
    total: 3,
    version: 3,
    final: true,
  });
  expect(c.stale).toBe(1);
  expect(c.invalid).toBe(1);
  expect(c.records.map((r) => r.outcome)).toEqual([
    'applied',
    'applied',
    'stale',
    'applied',
    'applied',
    'invalid',
  ]);
  expect(server.last().url).toBe('/live');
});

test('a poll_state for a poll it has not seen starts it; reconnects after a drop and starts again from the new snapshot', async () => {
  server.handle(({ socket }) => {
    if (server.connections.length === 1) {
      send(socket, { type: 'tally_snapshot', polls: [] });
      send(socket, { type: 'poll_state', poll_id: 'poll-2', state: 'open', version: 0 });
      socket.terminate();
    } else {
      send(socket, {
        type: 'tally_snapshot',
        polls: [{ poll_id: 'poll-2', state: 'open', counts: counts(4, 0), total: 4, version: 4 }],
      });
    }
  });
  const c = new TallyProtocolClient({ url: server.url, reconnect: { initialMs: 1, maxMs: 2 } });
  client = c;
  c.start();
  await c.waitFor(() => c.snapshots === 2, { ...BOUND, what: 'the second snapshot' });
  expect(c.connections).toBe(2);
  expect(c.closes).toEqual([1006]);
  expect(c.tally('poll-2')).toMatchObject({ state: 'open', version: 4, total: 4 });
  expect(c.records[1]).toMatchObject({ type: 'poll_state', pollId: 'poll-2', version: 0 });
  expect(c.describeState()).toContain('snapshots=2');
});

test('stop closes the socket and schedules no reconnect', async () => {
  server.handle(({ socket }) => send(socket, { type: 'tally_snapshot', polls: [] }));
  const c = new TallyProtocolClient({ url: server.url, reconnect: { initialMs: 1, maxMs: 1 } });
  c.start();
  await c.waitFor(() => c.snapshots === 1, { ...BOUND, what: 'the snapshot' });
  const serverSide = server.last().socket;
  const closedOnServer = new Promise((resolve) => serverSide.once('close', resolve));
  c.stop();
  await closedOnServer;
  // The client ignores the close of a socket it stopped: nothing recorded, nothing scheduled.
  expect(c.closes).toEqual([]);
  expect(c.connections).toBe(1);
  expect(server.connections).toHaveLength(1);
});
