import { VoteServiceMessageSchema } from '../../src/messages';
import type { VoteServiceMessage } from '../../src/messages';
import { TallyHub } from '../../src/server/tally-hub';
import type { HubSocket, TallySource } from '../../src/server/tally-hub';

class FakeHubSocket implements HubSocket {
  readonly sent: VoteServiceMessage[] = [];
  readyState = 1;
  closedWith: number | undefined;
  private closeListener: () => void = () => undefined;

  send(data: string): void {
    // Every message on the wire must match its schema (the phase 5 contract).
    this.sent.push(VoteServiceMessageSchema.parse(JSON.parse(data)));
  }

  on(_event: 'close', listener: () => void): void {
    this.closeListener = listener;
  }

  close(code: number): void {
    this.closedWith = code;
    this.closeListener();
  }
}

function setup() {
  const tallies = new Map<
    string,
    { counts: Record<string, number>; total: number; version: number }
  >();
  const states = new Map<string, 'not_open' | 'open' | 'closed'>();
  const source: TallySource = {
    pollIds: () => [...states.keys()],
    state: (id) => states.get(id) ?? 'not_open',
    tally: (id) => tallies.get(id) ?? { counts: {}, total: 0, version: 0 },
  };
  const deferred: (() => void)[] = [];
  const hub = new TallyHub(source, (fn) => deferred.push(fn));
  const flush = () => {
    while (deferred.length > 0) deferred.shift()!();
  };
  return { hub, tallies, states, flush, deferred };
}

describe('TallyHub', () => {
  test('sends a tally_snapshot of every poll on connect', () => {
    const { hub, tallies, states } = setup();
    states.set('poll-1', 'open');
    tallies.set('poll-1', { counts: { 'option-a': 2 }, total: 2, version: 2 });
    const socket = new FakeHubSocket();
    hub.join(socket);
    expect(socket.sent).toEqual([
      {
        type: 'tally_snapshot',
        polls: [
          { poll_id: 'poll-1', state: 'open', counts: { 'option-a': 2 }, total: 2, version: 2 },
        ],
      },
    ]);
  });

  test('R-09: a burst of accepted votes gives one tally per poll per event-loop turn', () => {
    const { hub, tallies, flush, deferred } = setup();
    const socket = new FakeHubSocket();
    hub.join(socket);
    for (let i = 1; i <= 50; i++) {
      tallies.set('poll-1', { counts: { 'option-a': i }, total: i, version: i });
      hub.voteAccepted('poll-1');
    }
    hub.voteAccepted('poll-2');
    expect(deferred).toHaveLength(1);
    flush();
    expect(socket.sent.slice(1)).toEqual([
      { type: 'tally', poll_id: 'poll-1', counts: { 'option-a': 50 }, total: 50, version: 50 },
      { type: 'tally', poll_id: 'poll-2', counts: {}, total: 0, version: 0 },
    ]);
    hub.voteAccepted('poll-1');
    expect(deferred).toHaveLength(1);
  });

  test('poll_state on open, and on close poll_state then a final tally (no separate pending tally)', () => {
    const { hub, tallies, states, flush } = setup();
    const socket = new FakeHubSocket();
    hub.join(socket);
    states.set('poll-1', 'open');
    hub.pollState('poll-1');
    tallies.set('poll-1', { counts: { 'option-a': 3 }, total: 3, version: 3 });
    hub.voteAccepted('poll-1');
    states.set('poll-1', 'closed');
    hub.pollClosed('poll-1');
    flush();
    expect(socket.sent.slice(1)).toEqual([
      { type: 'poll_state', poll_id: 'poll-1', state: 'open', version: 0 },
      { type: 'poll_state', poll_id: 'poll-1', state: 'closed', version: 3 },
      {
        type: 'tally',
        poll_id: 'poll-1',
        counts: { 'option-a': 3 },
        total: 3,
        version: 3,
        final: true,
      },
    ]);
  });

  test('skips sockets that are not open and forgets closed ones', () => {
    const { hub, states } = setup();
    const closing = new FakeHubSocket();
    const open = new FakeHubSocket();
    hub.join(closing);
    hub.join(open);
    closing.readyState = 2;
    states.set('poll-1', 'open');
    hub.pollState('poll-1');
    expect(closing.sent).toHaveLength(1);
    expect(open.sent).toHaveLength(2);
    expect(hub.size).toBe(2);
    open.close(1000);
    expect(hub.size).toBe(1);
  });

  test('a new run closes every socket with 4001, so clients start again from a tally_snapshot', () => {
    const { hub } = setup();
    const a = new FakeHubSocket();
    hub.join(a);
    expect(hub.closeAll(4001, 'new run')).toBe(1);
    expect(a.closedWith).toBe(4001);
    expect(hub.size).toBe(0);
  });
});
