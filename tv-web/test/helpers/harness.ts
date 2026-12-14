import { AppStore } from '../../src/app/app-store';
import { readSettings } from '../../src/app/settings';
import type { PollConfigWire, Snapshot } from '../../src/logic/messages';
import { FakeScheduler } from './fake-scheduler';
import { fakeHttp } from './fake-http';
import { fakeSockets } from './fake-socket';
import type { FakeSocket } from './fake-socket';
import { msg, POLL_1, snapshot, voteMsg } from './fixtures';

export const PAGE_URL = 'http://tv.test/';

/**
 * The whole client with fake transports: the real live-client, vote-client,
 * reducers and store, over fake sockets, a fake HTTP backend and a fake
 * scheduler. Nothing waits on real time.
 */
export function createHarness(options: { search?: string; polls?: PollConfigWire[] } = {}) {
  const scheduler = new FakeScheduler();
  const live = fakeSockets();
  const vote = fakeSockets();
  const http = fakeHttp({ polls: options.polls ?? [POLL_1] });
  let monotonic = 0;
  let keys = 0;
  const store = new AppStore({
    settings: readSettings(options.search ?? ''),
    pageUrl: PAGE_URL,
    fetch: http.fetch,
    createSocket: (url) =>
      new URL(url).pathname.startsWith('/live-sim/') ? live.factory(url) : vote.factory(url),
    scheduler,
    monotonic: () => monotonic,
    newKey: (pollId) => `test-key-${pollId}-${++keys}`,
  });

  let liveSocket: FakeSocket | null = null;
  let voteSocket: FakeSocket | null = null;

  return {
    store,
    scheduler,
    live,
    vote,
    http,
    tickMonotonic(ms: number) {
      monotonic += ms;
    },
    /** Starts the store and answers both sockets: a live-sim snapshot and an empty tally snapshot. */
    async connect(first: Snapshot = snapshot()) {
      const liveCount = live.sockets.length + 1;
      const voteCount = vote.sockets.length + 1;
      store.start();
      liveSocket = await live.whenCount(liveCount);
      voteSocket = await vote.whenCount(voteCount);
      liveSocket.open();
      liveSocket.send(msg.snapshot(first));
      voteSocket.open();
      voteSocket.send(voteMsg.tallySnapshot());
      scheduler.flushFrames();
    },
    liveSocket(): FakeSocket {
      if (!liveSocket || liveSocket.isClosed) liveSocket = live.last();
      return liveSocket;
    },
    voteSocket(): FakeSocket {
      if (!voteSocket || voteSocket.isClosed) voteSocket = vote.last();
      return voteSocket;
    },
    /** Sends live-sim messages in this order, all before the next frame. */
    sendLive(...messages: unknown[]) {
      const socket = this.liveSocket();
      for (const m of messages) socket.send(m);
    },
    /** Runs the next animation frame: everything received so far is applied as one batch. */
    paint() {
      scheduler.flushFrames();
    },
  };
}

export type Harness = ReturnType<typeof createHarness>;

/** Lets pending promise callbacks run (resolved promises, not timers). */
export async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}
