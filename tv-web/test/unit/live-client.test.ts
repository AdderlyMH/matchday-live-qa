import { GAP_TIMEOUT_MS, LiveClient } from '../../src/logic/live-client';
import type { LiveBatch } from '../../src/logic/live-client';
import type { ConnectionStatus } from '../../src/logic/socket';
import { FakeScheduler } from '../helpers/fake-scheduler';
import { fakeSockets } from '../helpers/fake-socket';
import { AD_BREAK_END, event, msg, POLL_OPEN, snapshot } from '../helpers/fixtures';

const URL_BASE = 'ws://tv.test/live-sim/live';

function setup(options: { prepare?: () => Promise<void> } = {}) {
  const scheduler = new FakeScheduler();
  const sockets = fakeSockets();
  const batches: LiveBatch[] = [];
  const statuses: ConnectionStatus[] = [];
  const prepare = jest.fn(options.prepare ?? (() => Promise.resolve()));
  const client = new LiveClient({
    url: URL_BASE,
    createSocket: sockets.factory,
    scheduler,
    prepare,
    onBatch: (b) => batches.push(b),
    onStatus: (s) => statuses.push(s),
  });
  return { client, scheduler, sockets, batches, statuses, prepare };
}

/** Starts the client and answers the first socket with a snapshot. */
async function connected(lastSeq = 0, run = 1) {
  const ctx = setup();
  ctx.client.start();
  const socket = await ctx.sockets.whenCount(1);
  socket.open();
  socket.send(msg.snapshot(snapshot({ last_seq: lastSeq, run })));
  ctx.scheduler.flushFrames();
  ctx.batches.length = 0;
  return { ...ctx, socket };
}

/** Lets resolved promise callbacks run (no timers). */
async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

const seqs = (batch: LiveBatch | undefined) => batch?.events.map((e) => e.seq);

describe('live-client: first connection', () => {
  test('R-02: "connected" is reported with the snapshot batch, not when the message arrives', async () => {
    const { client, sockets, scheduler, batches, statuses } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    socket.send(msg.snapshot());
    expect(statuses).toEqual(['connecting']);
    scheduler.flushFrames();
    expect(batches).toEqual([
      { snapshot: { snapshot: snapshot(), reset: false }, events: [], connected: true },
    ]);
    expect(statuses).toEqual(['connecting', 'connected']);
  });

  test('R-03: a drop before the snapshot batch is delivered does not report connected', async () => {
    const { client, sockets, scheduler, batches, statuses } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    socket.send(msg.snapshot());
    socket.drop(1006);
    scheduler.flushFrames();
    expect(batches[0]?.connected).toBe(false);
    expect(statuses).toEqual(['connecting']);
  });

  test('R-02: connects without since, after prepare (poll configs), and applies the snapshot', async () => {
    const { client, sockets, scheduler, batches, statuses, prepare } = setup();
    client.start();
    expect(statuses).toEqual(['connecting']);
    const socket = await sockets.whenCount(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(socket.url).toBe(URL_BASE);
    socket.open();
    socket.send(msg.snapshot(snapshot({ last_seq: 4 })));
    expect(batches).toEqual([]); // nothing until the next frame
    scheduler.flushFrames();
    expect(batches).toEqual([
      {
        snapshot: { snapshot: snapshot({ last_seq: 4 }), reset: false },
        events: [],
        connected: true,
      },
    ]);
    expect(client.appliedSeq).toBe(4);
    expect(client.run).toBe(1);
    expect(statuses).toEqual(['connecting', 'connected']);
  });

  test('R-08: unknown messages, garbage and events before the first message are ignored', async () => {
    const { client, sockets, scheduler, batches } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    socket.send(msg.event(AD_BREAK_END));
    socket.send('{not json');
    socket.send({ type: 'heartbeat' });
    socket.send(msg.snapshot());
    socket.send({ type: 'event', event: { nonsense: true } });
    scheduler.flushFrames();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.events).toEqual([]);
  });
});

describe('live-client: ordering (R-01, R-04)', () => {
  test('R-04: duplicates (seq at or below the applied seq) are dropped and do not open a gap', async () => {
    const { socket, scheduler, batches } = await connected();
    socket.send(msg.event(AD_BREAK_END));
    socket.send(msg.event(AD_BREAK_END));
    socket.send(msg.event(POLL_OPEN));
    scheduler.flushFrames();
    socket.send(msg.event(POLL_OPEN));
    scheduler.flushFrames();
    expect(batches.map(seqs)).toEqual([[1, 2]]);
    // A duplicate is not a gap: no gap timer, so no needless forced reconnect.
    expect(scheduler.pending).toBe(0);
    scheduler.advance(GAP_TIMEOUT_MS);
    expect(socket.closedByClient).toBe(false);
  });

  test('R-01, R-04: events arriving out of order are applied in seq order, in one batch', async () => {
    const { socket, scheduler, batches } = await connected();
    socket.send(msg.event(POLL_OPEN)); // seq 2 first: buffered
    expect(scheduler.pendingFrames).toBe(0);
    socket.send(msg.event(AD_BREAK_END)); // seq 1 fills the gap
    scheduler.flushFrames();
    expect(batches.map(seqs)).toEqual([[1, 2]]);
  });

  test('R-01: a burst of messages is delivered as one batch in one frame', async () => {
    const { socket, scheduler, batches } = await connected();
    socket.send(msg.event(AD_BREAK_END));
    socket.send(msg.event(POLL_OPEN));
    socket.send(msg.event(event(3, 'goal', { team: 'home' })));
    expect(scheduler.pendingFrames).toBe(1);
    expect(scheduler.flushFrames()).toBe(1);
    expect(batches).toHaveLength(1);
    expect(seqs(batches[0])).toEqual([1, 2, 3]);
  });

  test('R-04: a gap that is filled in time cancels the gap timer', async () => {
    const { socket, scheduler } = await connected();
    socket.send(msg.event(event(3, 'goal', { team: 'home' })));
    expect(scheduler.delays).toEqual([GAP_TIMEOUT_MS]);
    socket.send(msg.event(POLL_OPEN));
    expect(scheduler.pending).toBe(1);
    socket.send(msg.event(AD_BREAK_END));
    expect(scheduler.pending).toBe(0);
  });

  test(`R-04: a gap open for ${GAP_TIMEOUT_MS} ms forces a reconnect with since; the replay fills it`, async () => {
    const { socket, sockets, scheduler, batches, statuses } = await connected();
    socket.send(msg.event(AD_BREAK_END));
    socket.send(msg.event(event(3, 'goal', { team: 'home' }))); // seq 2 is missing
    scheduler.flushFrames();
    expect(batches.map(seqs)).toEqual([[1]]);
    scheduler.advance(GAP_TIMEOUT_MS - 1);
    expect(sockets.sockets).toHaveLength(1);
    scheduler.advance(1);
    expect(socket.closedByClient).toBe(true);
    const resumed = await sockets.whenCount(2);
    expect(resumed.query).toEqual({ since: '1', run: '1' });
    expect(statuses.at(-1)).toBe('connected'); // a deliberate reconnect does not show the banner
    resumed.open();
    resumed.send(msg.resumed(1));
    resumed.send(msg.event(POLL_OPEN));
    resumed.send(msg.event(event(3, 'goal', { team: 'home' })));
    scheduler.flushFrames();
    expect(batches.map(seqs)).toEqual([[1], [2, 3]]);
  });
});

describe('live-client: reconnect rules (live-sim README)', () => {
  test('R-03: after a drop it reconnects with since=<applied seq>&run=<run>, keeps state on resumed', async () => {
    const { socket, sockets, scheduler, batches, statuses, prepare } = await connected(0, 2);
    socket.send(msg.event(AD_BREAK_END));
    socket.send(msg.event(POLL_OPEN));
    scheduler.flushFrames();
    socket.drop(1006);
    expect(statuses.at(-1)).toBe('reconnecting');
    expect(scheduler.delays).toEqual([250]);
    scheduler.advance(250);
    const next = await sockets.whenCount(2);
    expect(next.query).toEqual({ since: '2', run: '2' });
    expect(prepare).toHaveBeenCalledTimes(1); // only fresh connections fetch configs
    next.open();
    next.send(msg.resumed(2, 2));
    next.send(msg.event(event(3, 'goal', { team: 'away' })));
    scheduler.flushFrames();
    expect(batches.at(-1)).toEqual({
      snapshot: null,
      events: [event(3, 'goal', { team: 'away' })],
    });
    expect(statuses.at(-1)).toBe('connected');
  });

  test('R-03: events accepted but not yet painted when the socket drops are still applied, and since counts them', async () => {
    const { socket, sockets, scheduler, batches } = await connected();
    socket.send(msg.event(AD_BREAK_END));
    socket.drop(1006);
    scheduler.advance(250);
    const next = await sockets.whenCount(2);
    expect(next.query.since).toBe('1');
    scheduler.flushFrames();
    expect(batches.map(seqs)).toEqual([[1]]);
  });

  test('R-02: close code 4001 (new run) reconnects at once WITHOUT since, after fetching configs again', async () => {
    const { socket, sockets, scheduler, prepare } = await connected(5);
    socket.drop(4001);
    expect(scheduler.delays).toEqual([0]);
    scheduler.runDue();
    const next = await sockets.whenCount(2);
    expect(next.url).toBe(URL_BASE);
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  test('R-02: a snapshot drops events accepted earlier in the same frame', async () => {
    const { socket, sockets, scheduler, batches } = await connected();
    socket.send(msg.event(AD_BREAK_END)); // run 1, not painted yet
    socket.drop(4001);
    scheduler.runDue();
    const next = await sockets.whenCount(2);
    next.send(msg.snapshot(snapshot({ run: 2 })));
    next.send(msg.event(AD_BREAK_END)); // seq 1 of run 2
    scheduler.flushFrames();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.snapshot?.snapshot.run).toBe(2);
    expect(seqs(batches[0])).toEqual([1]);
  });

  test('R-02: a reset:true snapshot is passed on with reset set, and the applied seq restarts', async () => {
    const { socket, sockets, scheduler, batches, client } = await connected(3);
    socket.drop(1006);
    scheduler.advance(250);
    const next = await sockets.whenCount(2);
    next.send(msg.snapshot(snapshot({ run: 2, last_seq: 0 }), true));
    scheduler.flushFrames();
    expect(batches.at(-1)?.snapshot).toMatchObject({ reset: true });
    expect(client.appliedSeq).toBe(0);
    expect(client.run).toBe(2);
  });

  test('R-02: across a live-sim restart, a wall-clock run id is sent back exactly and the reset snapshot of the new process replaces it', async () => {
    // live-sim's run ids are wall-clock ms (docs/adr/0014): 13 digits, beyond 32 bits.
    const oldRun = 1_797_000_000_000;
    const newRun = 1_797_000_005_000;
    const { socket, sockets, scheduler, batches, client } = await connected(3, oldRun);
    expect(client.run).toBe(oldRun);
    socket.drop(1006); // the old process is gone
    scheduler.advance(250);
    const next = await sockets.whenCount(2);
    expect(next.query).toEqual({ since: '3', run: '1797000000000' });
    next.send(msg.snapshot(snapshot({ run: newRun, last_seq: 7 }), true));
    scheduler.flushFrames();
    expect(batches.at(-1)?.snapshot).toMatchObject({ reset: true, snapshot: { run: newRun } });
    expect(client.run).toBe(newRun);
    expect(client.appliedSeq).toBe(7);
  });

  test('R-02: a resumed for another run is not trusted: it reconnects without since', async () => {
    const { socket, sockets, scheduler } = await connected(3, 1);
    socket.drop(1006);
    scheduler.advance(250);
    const next = await sockets.whenCount(2);
    next.send(msg.resumed(3, 9));
    expect(next.closedByClient).toBe(true);
    scheduler.runDue();
    const fresh = await sockets.whenCount(3);
    expect(fresh.url).toBe(URL_BASE);
  });

  test('R-04: replayed events at or below since after a resume are dropped', async () => {
    const { socket, sockets, scheduler, batches } = await connected(2);
    socket.drop(1006);
    scheduler.advance(250);
    const next = await sockets.whenCount(2);
    next.send(msg.resumed(2));
    next.send(msg.event(POLL_OPEN));
    next.send(msg.event(event(3, 'goal', { team: 'home' })));
    scheduler.flushFrames();
    expect(batches.map(seqs)).toEqual([[3]]);
  });

  test('backoff: 250 ms doubling up to 5 s while attempts fail; it resets after a success', async () => {
    const { client, sockets, scheduler } = setup();
    client.start();
    let socket = await sockets.whenCount(1);
    socket.send(msg.snapshot());
    for (let i = 0; i < 8; i += 1) {
      socket.drop(1006);
      scheduler.advance(10_000);
      socket = await sockets.whenCount(i + 2);
    }
    expect(scheduler.history).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000, 5000]);
    socket.send(msg.resumed(0));
    socket.drop(1006);
    expect(scheduler.history.at(-1)).toBe(250);
  });

  test('a failed prepare (live-sim unreachable) counts as a failed attempt and is retried', async () => {
    let fail = true;
    const { client, sockets, scheduler, prepare, statuses } = setup({
      prepare: () => (fail ? Promise.reject(new Error('offline')) : Promise.resolve()),
    });
    client.start();
    await flushPromises();
    expect(sockets.sockets).toHaveLength(0);
    expect(scheduler.delays).toEqual([250]);
    expect(statuses).toEqual(['connecting']);
    fail = false;
    scheduler.advance(250);
    await sockets.whenCount(1);
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  test('stop closes the socket, cancels timers and never reconnects', async () => {
    const { client, socket, scheduler, sockets, statuses } = await connected();
    socket.send(msg.event(event(3, 'goal', { team: 'home' }))); // gap timer
    socket.send(msg.event(AD_BREAK_END)); // frame
    const seen = statuses.length;
    client.stop();
    expect(socket.closedByClient).toBe(true);
    expect(scheduler.pending).toBe(0);
    expect(scheduler.pendingFrames).toBe(0);
    scheduler.advance(60_000);
    expect(sockets.sockets).toHaveLength(1);
    expect(statuses).toHaveLength(seen);
  });

  test('stop while prepare is still running makes no socket', async () => {
    let release: () => void = () => undefined;
    const { client, sockets } = setup({
      prepare: () => new Promise<void>((resolve) => (release = resolve)),
    });
    client.start();
    client.stop();
    release();
    await flushPromises();
    expect(sockets.sockets).toHaveLength(0);
  });
});
