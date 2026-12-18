import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { VoteLedger } from '../../src/domain/ledger';
import type { PollInfo } from '../../src/domain/poll';
import { VoteEngine } from '../../src/engine/vote-engine';
import type { LiveSimEvent } from '../../src/link/live-sim-link';
import { HttpPollConfigSource, LiveSimUnavailableError } from '../../src/link/poll-config-source';
import type { LivePoll, PollConfigSource } from '../../src/link/poll-config-source';
import { MemoryVoteStore } from '../../src/store/memory-store';

const poll1: PollInfo = {
  id: 'poll-1',
  question: 'Who will score next?',
  options: [
    { id: 'option-a', label: 'A' },
    { id: 'option-b', label: 'B' },
  ],
};

/** What live-sim's GET /polls/poll-1 reports; tests change it to move the poll on. */
const notOpen: Omit<LivePoll, keyof PollInfo> = {
  run: 1,
  state: 'not_open',
  opened_seq: null,
  closed_seq: null,
};

class FakeConfigs implements PollConfigSource {
  down = false;
  calls = 0;
  status = notOpen;
  pollConfig(id: string): Promise<LivePoll | undefined> {
    this.calls += 1;
    if (this.down) return Promise.reject(new LiveSimUnavailableError('connection refused'));
    return Promise.resolve(id === 'poll-1' ? { ...poll1, ...this.status } : undefined);
  }
}

function snapshotAt(lastSeq: number, run = 1) {
  return {
    run,
    last_seq: lastSeq,
    poll: { id: null, question: null, options: [], state: 'none' },
  };
}

function ev(seq: number, type: string, payload: Record<string, unknown> = {}): LiveSimEvent {
  return { id: `evt-${seq}`, seq, at: 0, type, payload };
}

function setup() {
  const configs = new FakeConfigs();
  const engine = new VoteEngine(new VoteLedger(new MemoryVoteStore()), configs);
  const notes: string[] = [];
  engine.attach({
    pollState: (id) => notes.push(`state:${id}:${engine.state(id)}`),
    pollClosed: (id) => notes.push(`closed:${id}`),
    voteAccepted: (id) => notes.push(`vote:${id}`),
    newRun: () => notes.push('new_run'),
  });
  return { engine, configs, notes };
}

describe('VoteEngine learning about a poll it has not seen (restart, late start)', () => {
  const vote = (engine: VoteEngine, member = 'member-z') =>
    engine.vote('poll-1', `key-${member}`, { member_id: member, option_id: 'option-a' });

  test('R-02, R-13: a poll live-sim reports closed (at a seq already applied) is closed: 409 poll_closed', async () => {
    const { engine, configs } = setup();
    engine.onSnapshot(snapshotAt(9));
    configs.status = { run: 1, state: 'closed', opened_seq: 2, closed_seq: 3 };
    expect(await vote(engine)).toEqual({
      kind: 'rejected',
      status: 409,
      body: { error: 'poll_closed' },
    });
    expect(engine.state('poll-1')).toBe('closed');
  });

  test('R-02: a poll live-sim reports open (at a seq already applied) is open and takes votes', async () => {
    const { engine, configs } = setup();
    engine.onSnapshot(snapshotAt(5));
    configs.status = { run: 1, state: 'open', opened_seq: 2, closed_seq: null };
    expect((await vote(engine)).kind).toBe('accepted');
  });

  test('R-02: a poll live-sim reports not open yet is 409 poll_not_open', async () => {
    const { engine } = setup();
    engine.onSnapshot(snapshotAt(5));
    expect(await vote(engine)).toMatchObject({ status: 409, body: { error: 'poll_not_open' } });
  });

  test('R-13: live-sim state vote-service has not applied yet is not used: it stays at the applied state', async () => {
    const { engine, configs } = setup();
    engine.onSnapshot(snapshotAt(2)); // applied up to seq 2: poll_open, but not poll_close (seq 3)
    configs.status = { run: 1, state: 'closed', opened_seq: 2, closed_seq: 3 };
    expect((await vote(engine)).kind).toBe('accepted');
    expect(engine.state('poll-1')).toBe('open');
  });

  test('R-02: a poll from another live-sim run is 503 live_sim_unavailable until vote-service resyncs', async () => {
    const { engine, configs } = setup();
    engine.onSnapshot(snapshotAt(9, 1));
    configs.status = { run: 2, state: 'open', opened_seq: 2, closed_seq: null };
    expect(await vote(engine)).toMatchObject({
      status: 503,
      body: { error: 'live_sim_unavailable' },
    });
    await expect(engine.onEvent(ev(10, 'poll_open', { poll_id: 'poll-1' }))).rejects.toThrow(
      /run 2/,
    );
  });
});

describe('VoteEngine following live-sim', () => {
  test('R-03: if live-sim is unreachable while applying poll_open, it throws so the link retries the event', async () => {
    const { engine, configs } = setup();
    configs.down = true;
    await expect(engine.onEvent(ev(1, 'poll_open', { poll_id: 'poll-1' }))).rejects.toThrow(
      LiveSimUnavailableError,
    );
    expect(engine.appliedSeq).toBe(0);
    configs.down = false;
    await engine.onEvent(ev(1, 'poll_open', { poll_id: 'poll-1' }));
    expect(engine.state('poll-1')).toBe('open');
    expect(engine.appliedSeq).toBe(1);
  });

  test('a poll_open for a poll live-sim does not know is applied as a no-op', async () => {
    const { engine, notes } = setup();
    await engine.onEvent(ev(1, 'poll_open', { poll_id: 'poll-9' }));
    expect(engine.pollIds()).toEqual([]);
    expect(notes).toEqual([]);
    expect(engine.appliedSeq).toBe(1);
  });

  test('poll_close for a poll it never saw open still records it closed', async () => {
    const { engine, notes } = setup();
    await engine.onEvent(ev(1, 'poll_close', { poll_id: 'poll-1' }));
    expect(engine.state('poll-1')).toBe('closed');
    expect(notes).toEqual(['closed:poll-1']);
  });

  test('ignores other event types and poll events without a poll_id, but still applies their seq', async () => {
    const { engine, configs } = setup();
    await engine.onEvent(ev(1, 'goal', { team: 'home' }));
    await engine.onEvent(ev(2, 'poll_open', {}));
    await engine.onEvent(ev(3, 'some_future_event'));
    expect(configs.calls).toBe(0);
    expect(engine.appliedSeq).toBe(3);
  });

  test('a snapshot with no poll changes nothing; one with an open poll opens it without asking live-sim', () => {
    const { engine, configs, notes } = setup();
    engine.onSnapshot({
      run: 1,
      last_seq: 4,
      poll: { id: null, question: null, options: [], state: 'none' },
    });
    expect(engine.pollIds()).toEqual([]);
    engine.onSnapshot({
      run: 1,
      last_seq: 5,
      poll: { id: 'poll-1', question: null, options: poll1.options, state: 'open' },
    });
    expect(engine.state('poll-1')).toBe('open');
    expect(engine.appliedSeq).toBe(5);
    expect(configs.calls).toBe(0);
    expect(notes).toEqual(['state:poll-1:open']);
  });

  test('a new run drops polls and votes and tells the hub', async () => {
    const { engine, notes } = setup();
    await engine.onEvent(ev(1, 'poll_open', { poll_id: 'poll-1' }));
    await engine.vote('poll-1', 'k', { member_id: 'member-a', option_id: 'option-a' });
    engine.onNewRun();
    expect(engine.pollIds()).toEqual([]);
    expect(engine.votes()).toEqual([]);
    expect(engine.tally('poll-1')).toEqual({ counts: {}, total: 0, version: 0 });
    expect(notes.at(-1)).toBe('new_run');
  });

  test('a new run clears an armed fail-next, so a failure meant for the old run never reaches the new one', async () => {
    const { engine } = setup();
    engine.setFailNext(1, 'error_before_commit');
    engine.onNewRun();
    await engine.onEvent(ev(1, 'poll_open', { poll_id: 'poll-1' }));
    const outcome = await engine.vote('poll-1', 'k', {
      member_id: 'member-a',
      option_id: 'option-a',
    });
    expect(outcome.kind).toBe('accepted');
  });

  test('a vote error that is not about live-sim is passed on', async () => {
    const engine = new VoteEngine(new VoteLedger(new MemoryVoteStore()), {
      pollConfig: () => Promise.reject(new Error('bug')),
    });
    await expect(
      engine.vote('poll-1', 'k', { member_id: 'm', option_id: 'option-a' }),
    ).rejects.toThrow('bug');
  });
});

describe('HttpPollConfigSource', () => {
  let server: Server;
  let base: string;
  let reply: { status: number; body: string };

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test('returns the poll configuration', async () => {
    reply = {
      status: 200,
      body: JSON.stringify({
        ...poll1,
        duration_ms: 30000,
        run: 1,
        state: 'closed',
        opened_at_ms: 0,
        closed_at_ms: 30000,
        opened_seq: 2,
        closed_seq: 3,
        extra: 1,
      }),
    };
    await expect(new HttpPollConfigSource(base).pollConfig('poll-1')).resolves.toEqual({
      ...poll1,
      run: 1,
      state: 'closed',
      opened_seq: 2,
      closed_seq: 3,
    });
  });

  test('a 404 means live-sim does not know the poll', async () => {
    reply = { status: 404, body: '{"error":"unknown poll poll-9"}' };
    await expect(new HttpPollConfigSource(base).pollConfig('poll-9')).resolves.toBeUndefined();
  });

  test.each([
    ['a 500', { status: 500, body: '{}' }, /answered 500/],
    ['an unexpected body', { status: 200, body: '{"id":1}' }, /unexpected body/],
  ])('%s is LiveSimUnavailableError', async (_what, response, message) => {
    reply = response;
    await expect(new HttpPollConfigSource(base).pollConfig('poll-1')).rejects.toThrow(message);
  });

  test('no server is LiveSimUnavailableError', async () => {
    await expect(
      new HttpPollConfigSource('http://127.0.0.1:1').pollConfig('poll-1'),
    ).rejects.toThrow(LiveSimUnavailableError);
  });
});
