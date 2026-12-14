import type { TallyMessage, VoteServiceMessage } from '../../src/messages';
import { startLiveSim, startVoteService, VOTE_003 } from '../helpers/stack';
import type { LiveSimHandle, VoteHandle } from '../helpers/stack';

const isTally = (m: VoteServiceMessage): m is TallyMessage => m.type === 'tally';

describe('tally push (GET /live on vote-service)', () => {
  let live: LiveSimHandle;
  let votes: VoteHandle;

  beforeEach(async () => {
    live = await startLiveSim();
    votes = await startVoteService(live.url);
  });

  afterEach(async () => {
    await votes.close();
    await live.close();
  });

  test('sends tally_snapshot, poll_state on open and close, tallies with rising versions, and a final tally', async () => {
    const client = await votes.tallyClient();
    await client.waitFor((m) => m.type === 'tally_snapshot', 'tally_snapshot');
    expect(client.messages[0]).toEqual({ type: 'tally_snapshot', polls: [] });

    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);
    await client.waitFor((m) => m.type === 'poll_state', 'poll_state open');

    for (const [member, option] of [
      ['member-a', 'option-a'],
      ['member-b', 'option-b'],
      ['member-c', 'option-b'],
    ] as const) {
      await votes.vote('poll-1', member, option);
      // Each vote is its own event-loop turn here, so each gets a tally.
    }
    await client.until(
      () => client.messages.filter(isTally).some((t) => t.version === 3),
      'tally v3',
    );

    await live.post('/control/advance', { ms: 30_000 });
    await votes.waitForSeq(3);
    const final = await client.waitFor(
      (m): m is TallyMessage => isTally(m) && m.final === true,
      'final tally',
    );

    expect(client.messages[1]).toEqual({
      type: 'poll_state',
      poll_id: 'poll-1',
      state: 'open',
      version: 0,
    });
    const versions = client.messages.filter(isTally).map((t) => t.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b)); // never goes down
    expect(client.messages.at(-2)).toEqual({
      type: 'poll_state',
      poll_id: 'poll-1',
      state: 'closed',
      version: 3,
    });
    expect(final).toEqual({
      type: 'tally',
      poll_id: 'poll-1',
      counts: { 'option-a': 1, 'option-b': 2, 'option-c': 0 },
      total: 3,
      version: 3,
      final: true,
    });
    const view = await votes.poll('poll-1');
    expect({ counts: view.counts, total: view.total, version: view.version }).toEqual({
      counts: final.counts,
      total: final.total,
      version: final.version,
    });
  });

  test('a client that connects mid-poll gets the current tally in its snapshot', async () => {
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);
    await votes.vote('poll-1', 'member-a', 'option-c');
    const client = await votes.tallyClient();
    const snapshot = await client.waitFor((m) => m.type === 'tally_snapshot', 'snapshot');
    expect(snapshot).toEqual({
      type: 'tally_snapshot',
      polls: [
        {
          poll_id: 'poll-1',
          state: 'open',
          counts: { 'option-a': 0, 'option-b': 0, 'option-c': 1 },
          total: 1,
          version: 1,
        },
      ],
    });
  });

  test('R-02: a new live-sim run closes tally sockets with 4001', async () => {
    const client = await votes.tallyClient();
    await client.waitFor((m) => m.type === 'tally_snapshot', 'snapshot');
    await live.post('/control/load', { scenario: VOTE_003 });
    expect(await client.closed).toEqual({ code: 4001, reason: 'new run' });
  });
});
