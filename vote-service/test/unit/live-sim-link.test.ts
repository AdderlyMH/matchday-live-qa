import { LiveSimLink } from '../../src/link/live-sim-link';
import type { LinkHandler, LiveSimEvent, LiveSimSnapshot } from '../../src/link/live-sim-link';
import { backoffDelay, realScheduler } from '../../src/link/scheduler';
import { FakeScheduler } from '../helpers/fake-scheduler';
import { fakeSocketFactory } from '../helpers/fake-socket';

function ev(seq: number, type = 'goal', payload: Record<string, unknown> = {}): LiveSimEvent {
  return { id: `evt-${String(seq).padStart(4, '0')}`, seq, at: 0, type, payload };
}

function snapshot(lastSeq: number, run = 1): LiveSimSnapshot {
  return {
    run,
    last_seq: lastSeq,
    poll: { id: null, question: null, options: [], state: 'none' },
  };
}

class RecordingHandler implements LinkHandler {
  readonly calls: string[] = [];
  failOnSeq: number | undefined;

  onNewRun(): void {
    this.calls.push('new_run');
  }

  onSnapshot(s: LiveSimSnapshot): void {
    this.calls.push(`snapshot:${s.last_seq}`);
  }

  onEvent(event: LiveSimEvent): Promise<void> {
    if (event.seq === this.failOnSeq) {
      this.failOnSeq = undefined;
      return Promise.reject(new Error('live-sim unavailable'));
    }
    this.calls.push(`event:${event.seq}`);
    return Promise.resolve();
  }
}

function setup() {
  const scheduler = new FakeScheduler();
  const { factory, sockets } = fakeSocketFactory();
  const handler = new RecordingHandler();
  const link = new LiveSimLink({
    liveSimUrl: 'http://127.0.0.1:4000',
    handler,
    scheduler,
    socketFactory: factory,
  });
  const current = () => sockets.at(-1)!;
  return { scheduler, sockets, handler, link, current };
}

describe('backoff', () => {
  test('doubles from 250 ms and caps at 5 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map(backoffDelay)).toEqual([
      250, 500, 1000, 2000, 4000, 5000, 5000, 5000,
    ]);
  });

  test('the production scheduler runs a task after its delay, and a cancelled task never runs', async () => {
    let cancelledRan = false;
    const cancel = realScheduler.schedule(0, () => {
      cancelledRan = true;
    });
    cancel();
    await new Promise<void>((resolve) => realScheduler.schedule(1, resolve));
    expect(cancelledRan).toBe(false);
  });
});

describe('LiveSimLink', () => {
  test('first connect has no since; a snapshot syncs state and sets applied_seq', async () => {
    const { link, current, handler } = setup();
    link.start();
    expect(current().url).toBe('ws://127.0.0.1:4000/live');
    expect(link.status).toBe('connecting');

    current().open();
    current().send({ type: 'snapshot', snapshot: snapshot(5) });
    await link.idle();

    expect(handler.calls).toEqual(['snapshot:5']);
    expect(link.appliedSeq).toBe(5);
    expect(link.run).toBe(1); // the live-sim run it follows
    expect(link.status).toBe('connected');
  });

  test('uses wss:// for an https live-sim', () => {
    const { factory, sockets } = fakeSocketFactory();
    new LiveSimLink({
      liveSimUrl: 'https://live-sim.example:4000',
      handler: new RecordingHandler(),
      scheduler: new FakeScheduler(),
      socketFactory: factory,
    }).start();
    expect(sockets[0]?.url).toBe('wss://live-sim.example:4000/live');
  });

  test('R-04: applies events in seq order whatever the arrival order, and drops duplicates', async () => {
    const { link, current, handler } = setup();
    link.start();
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    for (const seq of [2, 1, 1, 3, 2, 4]) current().send({ type: 'event', event: ev(seq) });
    current().send({ type: 'event', event: ev(3) }); // re-delivered after it was applied
    await link.idle();

    expect(handler.calls).toEqual(['snapshot:0', 'event:1', 'event:2', 'event:3', 'event:4']);
    expect(link.appliedSeq).toBe(4);
  });

  test('R-04: an event after a gap waits until the gap is filled', async () => {
    const { link, current, handler } = setup();
    link.start();
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    current().send({ type: 'event', event: ev(2) });
    await link.idle();
    expect(link.appliedSeq).toBe(0);
    current().send({ type: 'event', event: ev(1) });
    await link.idle();
    expect(handler.calls).toEqual(['snapshot:0', 'event:1', 'event:2']);
  });

  test('R-03: after a drop it reconnects with since=<applied_seq> and keeps state on resumed', async () => {
    const { link, current, handler, scheduler, sockets } = setup();
    link.start();
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    current().send({ type: 'event', event: ev(1) });
    current().send({ type: 'event', event: ev(2) });
    await link.idle();

    current().drop(1006);
    await link.idle();
    expect(link.status).toBe('connecting');
    expect(scheduler.delays).toEqual([250]);

    scheduler.runNext();
    expect(sockets).toHaveLength(2);
    expect(current().url).toBe('ws://127.0.0.1:4000/live?since=2&run=1');
    current().open();
    current().send({ type: 'resumed', from_seq: 2, run: 1 });
    current().send({ type: 'event', event: ev(2) }); // at or below since: ignored
    current().send({ type: 'event', event: ev(3) });
    await link.idle();

    expect(handler.calls).toEqual(['snapshot:0', 'event:1', 'event:2', 'event:3']);
    expect(link.status).toBe('connected');
  });

  test('backs off 250 ms, 500 ms, 1 s … up to 5 s while live-sim is down, and starts again at 250 ms after a sync', async () => {
    const { link, current, scheduler } = setup();
    link.start();
    for (let i = 0; i < 7; i++) {
      current().drop(1006); // connection refused: closes without opening
      await link.idle();
      scheduler.runNext();
    }
    expect(scheduler.history).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000]);

    current().open();
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    await link.idle();
    current().drop(1006);
    await link.idle();
    expect(scheduler.delays).toEqual([250]);
  });

  test('R-02: a snapshot with reset: true starts a new run: drop everything, then sync', async () => {
    const { link, current, handler, scheduler } = setup();
    link.start();
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    current().send({ type: 'event', event: ev(1) });
    await link.idle();
    current().drop();
    await link.idle();
    scheduler.runNext();

    current().send({ type: 'snapshot', reset: true, snapshot: snapshot(0, 2) });
    await link.idle();
    expect(handler.calls).toEqual(['snapshot:0', 'event:1', 'new_run', 'snapshot:0']);
    expect(link.run).toBe(2);
    expect(link.appliedSeq).toBe(0);
  });

  test('R-02: close code 4001 starts a new run and reconnects without since', async () => {
    const { link, current, handler, scheduler } = setup();
    link.start();
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    current().send({ type: 'event', event: ev(1) });
    await link.idle();

    current().drop(4001);
    await link.idle();
    expect(handler.calls.at(-1)).toBe('new_run');
    expect(link.appliedSeq).toBe(0);
    expect(link.status).toBe('connecting');

    scheduler.runNext();
    expect(current().url).toBe('ws://127.0.0.1:4000/live');
    current().send({ type: 'snapshot', snapshot: snapshot(0, 2) });
    await link.idle();
    expect(link.run).toBe(2); // live-sim's new run, learned from its snapshot
  });

  test('R-03: if applying an event fails, it drops the socket and the event is retried after resume', async () => {
    const { link, current, handler, scheduler } = setup();
    link.start();
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    handler.failOnSeq = 1;
    current().send({ type: 'event', event: ev(1) });
    current().send({ type: 'event', event: ev(2) });
    await link.idle();

    expect(current().terminated).toBe(true);
    expect(link.appliedSeq).toBe(0);
    scheduler.runNext();
    expect(current().url).toBe('ws://127.0.0.1:4000/live?since=0&run=1');
    current().send({ type: 'resumed', from_seq: 0, run: 1 });
    current().send({ type: 'event', event: ev(1) });
    current().send({ type: 'event', event: ev(2) });
    await link.idle();
    expect(handler.calls).toEqual(['snapshot:0', 'event:1', 'event:2']);
  });

  test('messages from a socket that was replaced are ignored', async () => {
    const { link, sockets, handler, scheduler } = setup();
    link.start();
    const old = sockets[0]!;
    old.send({ type: 'snapshot', snapshot: snapshot(0) });
    await link.idle();
    old.drop();
    await link.idle();
    scheduler.runNext();
    old.send({ type: 'event', event: ev(1) });
    await link.idle();
    expect(handler.calls).toEqual(['snapshot:0']);
  });

  test('ignores messages it cannot read and events before the first snapshot', async () => {
    const { link, current, handler } = setup();
    link.start();
    current().send('not json');
    current().send({ type: 'tally_delta' });
    current().send({ type: 'event', event: ev(1) });
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    await link.idle();
    expect(handler.calls).toEqual(['snapshot:0']);
  });

  test('waitForSeq resolves once applied_seq (and the run) reach the target, or reports a timeout', async () => {
    const { link, current } = setup();
    link.start();
    const waiting = link.waitForSeq(2, 0, 5000);
    current().send({ type: 'snapshot', snapshot: snapshot(0) });
    current().send({ type: 'event', event: ev(1) });
    current().send({ type: 'event', event: ev(2) });
    await expect(waiting).resolves.toBe(true);
    await expect(link.waitForSeq(1, 1, 5000)).resolves.toBe(true);
    await expect(link.waitForSeq(1, 2, 1)).resolves.toBe(false); // run 2 never comes
    await expect(link.waitForSeq(99, 0, 1)).resolves.toBe(false);
  });

  test('restart starts a new run and reconnects at once without since', async () => {
    const { link, current, handler, sockets } = setup();
    link.start();
    current().send({ type: 'snapshot', snapshot: snapshot(3) });
    await link.idle();
    link.restart();
    await link.idle();
    expect(sockets[0]?.closedByClient).toBe(true);
    expect(handler.calls).toEqual(['snapshot:3', 'new_run']);
    expect(sockets).toHaveLength(2);
    expect(current().url).toBe('ws://127.0.0.1:4000/live');
    expect(link.appliedSeq).toBe(0);
    expect(link.status).toBe('connecting'); // a wait-for-seq now waits for the fresh snapshot
  });

  test('stop closes the socket and cancels any reconnect', async () => {
    const { link, current, scheduler, sockets } = setup();
    link.start();
    current().drop();
    await link.idle();
    expect(scheduler.pending).toBe(1);
    link.stop();
    expect(scheduler.pending).toBe(0);

    const second = setup();
    second.link.start();
    second.link.stop();
    expect(second.sockets[0]?.closedByClient).toBe(true);
    await second.link.idle();
    expect(second.scheduler.pending).toBe(0);
    expect(sockets).toHaveLength(1);
  });
});
