import { COUNTDOWN_TICK_MS, TIME_SYNC_MS } from '../../src/app/app-store';
import { accepted } from '../helpers/fake-http';
import {
  AD_BREAK_END,
  event,
  msg,
  POLL_1,
  POLL_CLOSE,
  POLL_OPEN,
  snapshot,
  voteMsg,
} from '../helpers/fixtures';
import { createHarness, settle } from '../helpers/harness';

const OPTION_A = 'poll-option--option-a';
const OPTION_B = 'poll-option--option-b';

async function pollOpen() {
  const h = createHarness();
  await h.connect();
  h.sendLive(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
  h.paint();
  return h;
}

describe('app-store', () => {
  test('R-01: the poll config is fetched before the first live connection', async () => {
    const h = createHarness();
    h.store.start();
    await h.live.whenCount(1);
    const order = h.http.requests.map((r) => new URL(r.url).pathname);
    expect(order).toContain('/live-sim/polls');
    expect(h.live.sockets[0]?.url).toBe('ws://tv.test/live-sim/live');
    expect(h.vote.sockets[0]?.url).toBe('ws://tv.test/vote/live');
  });

  test('notifies subscribers once per batch, and unsubscribe stops it', async () => {
    const h = createHarness();
    await h.connect();
    let calls = 0;
    const unsubscribe = h.store.subscribe(() => (calls += 1));
    h.sendLive(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    expect(calls).toBe(0);
    h.paint();
    expect(calls).toBe(1);
    unsubscribe();
    h.sendLive(msg.event(event(3, 'goal', { team: 'home' })));
    h.paint();
    expect(calls).toBe(1);
  });

  test('R-01: a frame between the two messages of one tick publishes one view with neither, then the poll (allowed: within one frame)', async () => {
    // The same case as the intermittent iOS VOTE-003 [a] run: ad_break_end and poll_open are
    // two WebSocket messages, and a paint can come between them. Batching is per frame, not
    // per tick, so the store publishes the frame in between; never the ad and the poll together.
    const h = createHarness();
    await h.connect();
    const seen: string[] = [];
    h.store.subscribe(() => {
      const v = h.store.getView();
      seen.push(v.adVisible ? (v.poll ? 'ad+poll' : 'ad') : v.poll ? 'poll' : '-');
    });
    h.sendLive(msg.event(AD_BREAK_END));
    h.paint();
    h.sendLive(msg.event(POLL_OPEN));
    h.paint();
    expect(seen).toEqual(['-', 'poll']);
    expect(h.store.getView().focus).toBe(OPTION_A);
  });

  test('R-01, R-11: when the poll appears focus moves to the first option', async () => {
    const h = await pollOpen();
    expect(h.store.getView().poll?.id).toBe('poll-1');
    expect(h.store.getView().focus).toBe(OPTION_A);
  });

  test('R-03: D-pad down then Enter sends exactly one vote, for option-b', async () => {
    const h = await pollOpen();
    expect(h.store.press('ArrowDown')).toBe(true);
    expect(h.store.getView().focus).toBe(OPTION_B);
    h.store.press('Enter');
    h.store.press('Enter');
    expect(h.store.getView().poll?.voteStatus).toBe('Vote sent');
    h.http.lastVote().respond(201, accepted('poll-1', 'option-b'));
    await settle();
    expect(h.store.getView().poll?.voteStatus).toBe('Voted');
    expect(h.http.votePosts()).toHaveLength(1);
    expect(h.http.votePosts()[0]?.body).toEqual({ member_id: 'member-a', option_id: 'option-b' });
    h.store.press('ArrowUp');
    h.store.press('Enter');
    expect(h.http.votePosts()).toHaveLength(1);
  });

  test('the member comes from the page URL', async () => {
    const h = createHarness({ search: '?member=member-z' });
    await h.connect();
    h.sendLive(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    h.paint();
    h.store.press('Enter');
    expect(h.http.votePosts()[0]?.body).toEqual({ member_id: 'member-z', option_id: 'option-a' });
  });

  test('R-03: a lost answer is retried with the same Idempotency-Key', async () => {
    const h = await pollOpen();
    h.store.press('Enter');
    h.http.lastVote().failNetwork();
    await settle();
    h.scheduler.advance(250);
    expect(h.http.votePosts()).toHaveLength(2);
    const keys = h.http.votePosts().map((r) => r.headers['Idempotency-Key']);
    expect(keys[0]).toBe(keys[1]);
    h.http.lastVote().respond(200, accepted('poll-1', 'option-a'));
    await settle();
    expect(h.store.getView().poll?.voteStatus).toBe('Voted');
  });

  test('Enter on feed-list does nothing; Back never leaves and lands on feed-list', async () => {
    const h = await pollOpen();
    h.store.press('Back');
    expect(h.store.getView().focus).toBe('feed-list');
    h.store.press('Enter');
    expect(h.http.votePosts()).toHaveLength(0);
  });

  test('R-11: after close focus goes to poll-dismiss; dismissing hides results and focuses feed-list', async () => {
    const h = await pollOpen();
    h.sendLive(msg.event(POLL_CLOSE));
    h.paint();
    expect(h.store.getView().poll?.phase).toBe('results');
    expect(h.store.getView().focus).toBe('poll-dismiss');
    h.store.press('Enter');
    expect(h.store.getView().poll).toBeNull();
    expect(h.store.getView().focus).toBe('feed-list');
  });

  test('activate() (a pointer click) does what Enter does', async () => {
    const h = await pollOpen();
    h.store.activate(OPTION_B);
    expect(h.http.votePosts()[0]?.body).toMatchObject({ option_id: 'option-b' });
    h.store.activate('feed-list');
    expect(h.http.votePosts()).toHaveLength(1);
  });

  test('R-06: the kill switch hides the panel, moves focus to feed-list and blocks votes', async () => {
    const h = await pollOpen();
    h.sendLive(msg.event(event(3, 'flag_change', { name: 'polls.enabled', enabled: false })));
    h.paint();
    expect(h.store.getView().poll).toBeNull();
    expect(h.store.getView().focus).toBe('feed-list');
    h.store.activate(OPTION_A);
    expect(h.http.votePosts()).toHaveLength(0);
  });

  test('R-06: the kill switch stops a scheduled vote retry', async () => {
    const h = await pollOpen();
    h.store.press('Enter');
    h.http.lastVote().failNetwork();
    await settle();
    expect(h.scheduler.delays).toContain(250);
    h.sendLive(msg.event(event(3, 'flag_change', { name: 'polls.enabled', enabled: false })));
    h.paint();
    h.scheduler.advance(10_000);
    expect(h.http.votePosts()).toHaveLength(1);
  });

  test('live tallies from vote-service show as counts', async () => {
    const h = await pollOpen();
    h.voteSocket().send(voteMsg.tally('poll-1', { 'option-a': 2, 'option-c': 1 }, 3));
    expect(h.store.getView().poll?.options.map((o) => o.count)).toEqual([2, 0, 1]);
  });

  test('connection banner: down until both sockets are up, and again while one reconnects', async () => {
    const h = createHarness();
    expect(h.store.getView().connectionDown).toBe(true);
    await h.connect();
    expect(h.store.getView().connectionDown).toBe(false);
    h.voteSocket().drop(1006);
    expect(h.store.getView().connectionDown).toBe(true);
    h.scheduler.advance(250);
    h.voteSocket().send(voteMsg.tallySnapshot());
    expect(h.store.getView().connectionDown).toBe(false);
  });

  test('announcer: goals and a poll opening are announced; a snapshot is not', async () => {
    const h = createHarness();
    await h.connect(snapshot({ ad_break: { active: false, started_at_ms: null } }));
    expect(h.store.getView().announcement).toBe('');
    h.sendLive(msg.event(event(1, 'goal', { team: 'away', scorer: 'K. Ostrander' })));
    h.paint();
    expect(h.store.getView().announcement).toBe(
      'Goal for Ironvale Foxes, K. Ostrander. Lumen Bay Lanterns 1, Ironvale Foxes 1.',
    );
    h.sendLive(msg.event(event(2, 'poll_open', { poll_id: 'poll-1' })));
    h.paint();
    expect(h.store.getView().announcement).toBe('Poll open: Who will score next?');
  });

  test('R-01: a poll that becomes visible when the ad break ends is announced then', async () => {
    const h = createHarness();
    await h.connect();
    h.sendLive(msg.event(event(1, 'poll_open', { poll_id: 'poll-1' })));
    h.paint();
    expect(h.store.getView().poll).toBeNull();
    h.sendLive(msg.event(event(2, 'ad_break_end')));
    h.paint();
    expect(h.store.getView().announcement).toBe('Poll open: Who will score next?');
  });

  test('R-05: the countdown follows GET /time (manual mode: frozen between samples)', async () => {
    const h = await pollOpen();
    expect(h.store.getView().poll?.countdown).toBe('0:30');
    h.http.state.time = { virtual_ms: 2000, running: false, mode: 'manual' };
    h.tickMonotonic(5000);
    h.scheduler.advance(TIME_SYNC_MS);
    await settle();
    expect(h.store.getView().poll?.countdown).toBe('0:28');
  });

  test('R-05: realtime mode counts down between samples with the monotonic clock', async () => {
    const h = await pollOpen();
    h.http.state.time = { virtual_ms: 0, running: true, mode: 'realtime' };
    h.scheduler.advance(TIME_SYNC_MS);
    await settle();
    h.tickMonotonic(3000);
    h.scheduler.advance(COUNTDOWN_TICK_MS);
    expect(h.store.getView().poll?.countdown).toBe('0:27');
  });

  test('a failed GET /time is tried again later', async () => {
    const h = await pollOpen();
    const before = h.http.requests.filter((r) => r.url.endsWith('/time')).length;
    h.http.state.time = { nonsense: true } as never;
    h.scheduler.advance(TIME_SYNC_MS);
    await settle();
    h.scheduler.advance(TIME_SYNC_MS);
    await settle();
    expect(h.http.requests.filter((r) => r.url.endsWith('/time')).length).toBe(before + 2);
  });

  test('R-01: a poll_open for a poll with no config fetches the configs again', async () => {
    const h = createHarness({ polls: [] });
    await h.connect();
    h.http.state.polls = [POLL_1];
    h.sendLive(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    h.paint();
    expect(h.store.getView().poll).toBeNull();
    await settle();
    expect(h.store.getView().poll?.id).toBe('poll-1');
  });

  test('R-02: a new run (4001) drops votes and dismissals: a poll with the same id starts fresh', async () => {
    const h = await pollOpen();
    h.store.press('Enter');
    h.http.lastVote().respond(201, accepted('poll-1', 'option-a'));
    await settle();
    h.liveSocket().drop(4001);
    h.scheduler.runDue();
    await h.live.whenCount(2);
    h.sendLive(msg.snapshot(snapshot({ run: 2 })), msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    h.paint();
    expect(h.store.getView().poll?.voteStatus).toBe('');
    h.store.press('Enter');
    expect(h.http.votePosts()).toHaveLength(2);
    const keys = h.http.votePosts().map((r) => r.headers['Idempotency-Key']);
    expect(keys[0]).not.toBe(keys[1]);
  });

  test('stop closes both sockets and timers', async () => {
    const h = await pollOpen();
    h.store.stop();
    expect(h.liveSocket().closedByClient).toBe(true);
    expect(h.voteSocket().closedByClient).toBe(true);
    expect(h.scheduler.pending).toBe(0);
  });
});
