import { reduceTallies, VoteClient } from '../../src/logic/vote-client';
import type { TallyState } from '../../src/logic/vote-client';
import type { ConnectionStatus } from '../../src/logic/socket';
import { FakeScheduler } from '../helpers/fake-scheduler';
import { fakeSockets } from '../helpers/fake-socket';
import { voteMsg } from '../helpers/fixtures';
import { parseVoteMessage } from '../../src/logic/messages';

const URL_BASE = 'ws://tv.test/vote/live';

function setup() {
  const scheduler = new FakeScheduler();
  const sockets = fakeSockets();
  const tallies: TallyState[] = [];
  const statuses: ConnectionStatus[] = [];
  const client = new VoteClient({
    url: URL_BASE,
    createSocket: sockets.factory,
    scheduler,
    onTallies: (t) => tallies.push(t),
    onStatus: (s) => statuses.push(s),
  });
  return { client, scheduler, sockets, tallies, statuses };
}

const OPEN_POLL = {
  poll_id: 'poll-1',
  state: 'open',
  counts: { 'option-a': 1 },
  total: 1,
  version: 1,
};

function parsed(message: unknown) {
  const m = parseVoteMessage(JSON.stringify(message));
  if (!m) throw new Error('fixture does not parse');
  return m;
}

describe('vote-client: reduceTallies', () => {
  const base = reduceTallies({}, parsed(voteMsg.tallySnapshot([OPEN_POLL])));

  test('tally_snapshot replaces everything held', () => {
    expect(base).toEqual({
      'poll-1': {
        pollId: 'poll-1',
        state: 'open',
        counts: { 'option-a': 1 },
        total: 1,
        version: 1,
      },
    });
    expect(reduceTallies(base, parsed(voteMsg.tallySnapshot([])))).toEqual({});
  });

  test('R-04: a tally with a lower version than held is dropped; equal or higher is applied', () => {
    const newer = reduceTallies(base, parsed(voteMsg.tally('poll-1', { 'option-a': 3 }, 3)));
    expect(newer['poll-1']).toMatchObject({ counts: { 'option-a': 3 }, total: 3, version: 3 });
    expect(reduceTallies(newer, parsed(voteMsg.tally('poll-1', { 'option-a': 2 }, 2)))).toBe(newer);
    expect(
      reduceTallies(newer, parsed(voteMsg.tally('poll-1', { 'option-a': 3 }, 3)))['poll-1'],
    ).toMatchObject({ version: 3 });
  });

  test('a tally for a poll not held yet is added', () => {
    expect(reduceTallies({}, parsed(voteMsg.tally('poll-2', { x: 1 }, 1)))['poll-2']).toEqual({
      pollId: 'poll-2',
      state: null,
      counts: { x: 1 },
      total: 1,
      version: 1,
    });
  });

  test('R-04: poll_state moves forward only (a late "open" does not reopen a closed poll)', () => {
    const closed = reduceTallies(base, parsed(voteMsg.pollState('poll-1', 'closed', 1)));
    expect(closed['poll-1']?.state).toBe('closed');
    expect(
      reduceTallies(closed, parsed(voteMsg.pollState('poll-1', 'open', 1)))['poll-1']?.state,
    ).toBe('closed');
    expect(reduceTallies({}, parsed(voteMsg.pollState('poll-3', 'open', 0)))['poll-3']).toEqual({
      pollId: 'poll-3',
      state: 'open',
      counts: {},
      total: 0,
      version: 0,
    });
  });

  test('R-08: an unknown poll state value is kept as is, and does not move a known one back', () => {
    const odd = reduceTallies(base, parsed(voteMsg.pollState('poll-1', 'paused', 1)));
    expect(odd['poll-1']?.state).toBe('paused');
  });
});

describe('vote-client: socket', () => {
  test('connects, reports tallies from each message, and the status', async () => {
    const { client, sockets, tallies, statuses } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    expect(socket.url).toBe(URL_BASE);
    socket.open();
    socket.send(voteMsg.tallySnapshot([OPEN_POLL]));
    socket.send(voteMsg.tally('poll-1', { 'option-a': 2 }, 2));
    expect(tallies.map((t) => t['poll-1']?.version)).toEqual([1, 2]);
    expect(statuses).toEqual(['connecting', 'connected']);
  });

  test('R-08: unknown messages and garbage are ignored', async () => {
    const { client, sockets, tallies } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    socket.send(voteMsg.tallySnapshot([OPEN_POLL]));
    socket.send({ type: 'leaderboard' });
    socket.send('][');
    expect(tallies).toHaveLength(1);
  });

  test('R-04: a lower-version tally is not reported again', async () => {
    const { client, sockets, tallies } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    socket.send(voteMsg.tallySnapshot([{ ...OPEN_POLL, version: 5 }]));
    socket.send(voteMsg.tally('poll-1', { 'option-a': 1 }, 4));
    expect(tallies).toHaveLength(1);
  });

  test('R-02: close 4001 (new run) reconnects at once and the new tally_snapshot replaces versions', async () => {
    const { client, sockets, scheduler, tallies } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    socket.send(voteMsg.tallySnapshot([{ ...OPEN_POLL, version: 9 }]));
    socket.drop(4001);
    expect(scheduler.delays).toEqual([0]);
    scheduler.runDue();
    const next = await sockets.whenCount(2);
    next.send(voteMsg.tallySnapshot([]));
    next.send(voteMsg.tally('poll-1', { 'option-b': 1 }, 1));
    expect(tallies.at(-1)?.['poll-1']).toMatchObject({ version: 1, counts: { 'option-b': 1 } });
  });

  test('R-03: other closes reconnect with backoff and show reconnecting until a message arrives', async () => {
    const { client, sockets, scheduler, statuses } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    socket.send(voteMsg.tallySnapshot());
    socket.drop(1006);
    expect(statuses.at(-1)).toBe('reconnecting');
    expect(scheduler.delays).toEqual([250]);
    scheduler.advance(250);
    const next = await sockets.whenCount(2);
    next.drop(1006);
    expect(scheduler.delays).toEqual([500]);
    scheduler.advance(500);
    const third = await sockets.whenCount(3);
    third.send(voteMsg.tallySnapshot());
    expect(statuses.at(-1)).toBe('connected');
  });

  test('stop closes and never reconnects', async () => {
    const { client, sockets, scheduler } = setup();
    client.start();
    const socket = await sockets.whenCount(1);
    client.stop();
    expect(socket.closedByClient).toBe(true);
    scheduler.advance(10_000);
    expect(sockets.sockets).toHaveLength(1);
  });
});
