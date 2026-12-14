import { IdempotencyStore } from '../../src/domain/idempotency';
import type { StoredVote } from '../../src/store/store';

const vote: StoredVote = {
  vote_id: 'vote-000001',
  idempotency_key: 'key-1',
  poll_id: 'poll-1',
  member_id: 'member-a',
  option_id: 'option-b',
  accepted_at_seq: 2,
};

describe('IdempotencyStore', () => {
  test('an unseen key is new', () => {
    expect(new IdempotencyStore().check('key-1', vote)).toEqual({ kind: 'new' });
  });

  test('R-03: the same key with the same payload replays the first vote', () => {
    const store = new IdempotencyStore();
    store.remember(vote);
    expect(
      store.check('key-1', { poll_id: 'poll-1', member_id: 'member-a', option_id: 'option-b' }),
    ).toEqual({ kind: 'replay', vote });
  });

  test.each([
    ['another option', { poll_id: 'poll-1', member_id: 'member-a', option_id: 'option-a' }],
    ['another member', { poll_id: 'poll-1', member_id: 'member-b', option_id: 'option-b' }],
    ['another poll', { poll_id: 'poll-2', member_id: 'member-a', option_id: 'option-b' }],
  ])('R-03: the same key with %s is a conflict', (_what, request) => {
    const store = new IdempotencyStore();
    store.remember(vote);
    expect(store.check('key-1', request)).toEqual({ kind: 'conflict', vote });
  });

  test('has, size and clear', () => {
    const store = new IdempotencyStore();
    store.remember(vote);
    expect(store.has('key-1')).toBe(true);
    expect(store.size).toBe(1);
    store.clear();
    expect(store.has('key-1')).toBe(false);
  });
});
