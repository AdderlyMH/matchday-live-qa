import { VoteLedger } from '../../src/domain/ledger';
import { MemoryVoteStore } from '../../src/store/memory-store';
import type { StoredVote } from '../../src/store/store';

function commit(ledger: VoteLedger, member: string, option: string, poll = 'poll-1', seq = 2) {
  return ledger.commit({
    idempotency_key: `key-${poll}-${member}`,
    poll_id: poll,
    member_id: member,
    option_id: option,
    accepted_at_seq: seq,
  });
}

describe('VoteLedger (tally)', () => {
  test('counts votes per option and per poll; version equals the number of accepted votes', () => {
    const ledger = new VoteLedger(new MemoryVoteStore());
    commit(ledger, 'member-a', 'option-a');
    commit(ledger, 'member-b', 'option-b');
    commit(ledger, 'member-c', 'option-b');
    commit(ledger, 'member-a', 'option-a', 'poll-2');

    expect(ledger.tally('poll-1', ['option-a', 'option-b', 'option-c'])).toEqual({
      counts: { 'option-a': 1, 'option-b': 2, 'option-c': 0 },
      total: 3,
      version: 3,
    });
    expect(ledger.tally('poll-2', ['option-a'])).toEqual({
      counts: { 'option-a': 1 },
      total: 1,
      version: 1,
    });
    expect(ledger.tally('poll-9', ['option-a'])).toEqual({
      counts: { 'option-a': 0 },
      total: 0,
      version: 0,
    });
  });

  test('gives deterministic vote ids in commit order', () => {
    const ledger = new VoteLedger(new MemoryVoteStore());
    expect(commit(ledger, 'member-a', 'option-a').vote_id).toBe('vote-000001');
    expect(commit(ledger, 'member-b', 'option-a').vote_id).toBe('vote-000002');
  });

  test('remembers the first vote of each member per poll', () => {
    const ledger = new VoteLedger(new MemoryVoteStore());
    const first = commit(ledger, 'member-a', 'option-b');
    expect(ledger.voteOf('poll-1', 'member-a')).toEqual(first);
    expect(ledger.voteOf('poll-1', 'member-b')).toBeUndefined();
    expect(ledger.voteOf('poll-2', 'member-a')).toBeUndefined();
  });

  test('refuses a second vote by the same member in the same poll (first vote wins)', () => {
    const ledger = new VoteLedger(new MemoryVoteStore());
    commit(ledger, 'member-a', 'option-b');
    expect(() =>
      ledger.commit({
        idempotency_key: 'other-key',
        poll_id: 'poll-1',
        member_id: 'member-a',
        option_id: 'option-a',
        accepted_at_seq: 3,
      }),
    ).toThrow(/already voted/);
    expect(ledger.tally('poll-1', ['option-a', 'option-b']).total).toBe(1);
  });

  test('refuses a reused idempotency key', () => {
    const ledger = new VoteLedger(new MemoryVoteStore());
    commit(ledger, 'member-a', 'option-b');
    expect(() =>
      ledger.commit({
        idempotency_key: 'key-poll-1-member-a',
        poll_id: 'poll-1',
        member_id: 'member-z',
        option_id: 'option-a',
        accepted_at_seq: 3,
      }),
    ).toThrow(/idempotency key/);
  });

  test('writes to the store before counting, so a failed write counts nothing', () => {
    const store = new MemoryVoteStore();
    store.append = () => {
      throw new Error('disk full');
    };
    const ledger = new VoteLedger(store);
    expect(() => commit(ledger, 'member-a', 'option-a')).toThrow('disk full');
    expect(ledger.votes()).toEqual([]);
    expect(
      ledger.check('key-poll-1-member-a', {
        poll_id: 'poll-1',
        member_id: 'member-a',
        option_id: 'option-a',
      }),
    ).toEqual({ kind: 'new' });
  });

  test('R-03: load rebuilds votes, tallies and idempotency keys from the store, skipping duplicates', () => {
    const stored: StoredVote[] = [
      {
        vote_id: 'vote-000001',
        idempotency_key: 'k1',
        poll_id: 'poll-1',
        member_id: 'member-a',
        option_id: 'option-a',
        accepted_at_seq: 2,
      },
      {
        vote_id: 'vote-000002',
        idempotency_key: 'k2',
        poll_id: 'poll-1',
        member_id: 'member-b',
        option_id: 'option-b',
        accepted_at_seq: 2,
      },
      // the same key twice, and the same member twice: never counted twice
      {
        vote_id: 'vote-000003',
        idempotency_key: 'k1',
        poll_id: 'poll-1',
        member_id: 'member-a',
        option_id: 'option-a',
        accepted_at_seq: 2,
      },
      {
        vote_id: 'vote-000004',
        idempotency_key: 'k4',
        poll_id: 'poll-1',
        member_id: 'member-b',
        option_id: 'option-a',
        accepted_at_seq: 3,
      },
    ];
    const store = new MemoryVoteStore(stored);
    const ledger = new VoteLedger(store);
    const warnings = ledger.load();

    expect(ledger.tally('poll-1', ['option-a', 'option-b'])).toEqual({
      counts: { 'option-a': 1, 'option-b': 1 },
      total: 2,
      version: 2,
    });
    expect(warnings).toEqual([
      'skipped vote-000003: idempotency key k1 already used',
      'skipped vote-000004: member-b already voted in poll-1',
    ]);
    expect(
      ledger.check('k2', { poll_id: 'poll-1', member_id: 'member-b', option_id: 'option-b' }),
    ).toEqual({
      kind: 'replay',
      vote: stored[1],
    });
    // the next id continues after the highest loaded one
    expect(commit(ledger, 'member-c', 'option-a').vote_id).toBe('vote-000005');
  });

  test('clear empties the ledger and the store', () => {
    const store = new MemoryVoteStore();
    const ledger = new VoteLedger(store);
    commit(ledger, 'member-a', 'option-a');
    ledger.clear();
    expect(ledger.votes()).toEqual([]);
    expect(store.load().votes).toEqual([]);
    expect(commit(ledger, 'member-a', 'option-a').vote_id).toBe('vote-000001');
  });
});
