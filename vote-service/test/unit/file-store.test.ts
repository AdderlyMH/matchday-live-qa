import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { VoteLedger } from '../../src/domain/ledger';
import { FileStoreCorruptError, FileVoteStore } from '../../src/store/file-store';
import { MemoryVoteStore } from '../../src/store/memory-store';
import type { StoredVote } from '../../src/store/store';

function vote(n: number, member = `member-${n}`): StoredVote {
  return {
    vote_id: `vote-${String(n).padStart(6, '0')}`,
    idempotency_key: `key-${n}`,
    poll_id: 'poll-1',
    member_id: member,
    option_id: n % 2 === 0 ? 'option-a' : 'option-b',
    accepted_at_seq: 2,
  };
}

describe('FileVoteStore', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'vote-store-'));
    file = path.join(dir, 'votes.jsonl');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('starts empty when there is no file and creates the folder', () => {
    const nested = path.join(dir, 'a', 'b');
    const store = new FileVoteStore(nested);
    expect(store.load()).toEqual({ votes: [], warnings: [] });
    store.append(vote(1));
    expect(readFileSync(path.join(nested, 'votes.jsonl'), 'utf8')).toBe(
      JSON.stringify(vote(1)) + '\n',
    );
  });

  test('round trip: one JSON line per accepted vote, read back in order', () => {
    const store = new FileVoteStore(dir);
    for (const n of [1, 2, 3]) store.append(vote(n));
    expect(readFileSync(file, 'utf8').trimEnd().split('\n')).toHaveLength(3);
    expect(new FileVoteStore(dir).load()).toEqual({
      votes: [vote(1), vote(2), vote(3)],
      warnings: [],
    });
  });

  test('R-03: a torn last line is ignored, reported, and cut off so the next append starts clean', () => {
    const store = new FileVoteStore(dir);
    store.append(vote(1));
    appendFileSync(file, '{"vote_id":"vote-000002","idempo'); // the process died mid-write

    const reopened = new FileVoteStore(dir);
    const loaded = reopened.load();
    expect(loaded.votes).toEqual([vote(1)]);
    expect(loaded.warnings).toEqual([
      'votes.jsonl: ignored a torn last line (32 bytes) and cut it off',
    ]);

    reopened.append(vote(3));
    expect(new FileVoteStore(dir).load()).toEqual({ votes: [vote(1), vote(3)], warnings: [] });
  });

  test('a complete last line without its newline is kept and the newline restored', () => {
    writeFileSync(file, JSON.stringify(vote(1)) + '\n' + JSON.stringify(vote(2)));
    const store = new FileVoteStore(dir);
    expect(store.load().votes).toEqual([vote(1), vote(2)]);
    store.append(vote(3));
    expect(new FileVoteStore(dir).load().votes).toEqual([vote(1), vote(2), vote(3)]);
  });

  test('a bad line in the middle is corruption, not a torn write: start-up fails with the line number', () => {
    writeFileSync(file, JSON.stringify(vote(1)) + '\nnot json\n' + JSON.stringify(vote(3)) + '\n');
    expect(() => new FileVoteStore(dir).load()).toThrow(FileStoreCorruptError);
    expect(() => new FileVoteStore(dir).load()).toThrow(/votes\.jsonl line 2/);
  });

  test('a line that is JSON but not a vote is corruption', () => {
    writeFileSync(file, '{"vote_id":1}\n' + JSON.stringify(vote(2)) + '\n');
    expect(() => new FileVoteStore(dir).load()).toThrow(/line 1/);
  });

  test('blank lines are ignored', () => {
    writeFileSync(file, JSON.stringify(vote(1)) + '\n\n');
    expect(new FileVoteStore(dir).load().votes).toEqual([vote(1)]);
  });

  test('clear empties the file', () => {
    const store = new FileVoteStore(dir);
    store.append(vote(1));
    store.clear();
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(new FileVoteStore(dir).load().votes).toEqual([]);
  });

  test('R-03: restart mid-poll: a new ledger on the same file keeps every vote once and replays old keys', () => {
    const before = new VoteLedger(new FileVoteStore(dir));
    before.load();
    for (const n of [1, 2, 3]) {
      before.commit({
        idempotency_key: `key-${n}`,
        poll_id: 'poll-1',
        member_id: `member-${n}`,
        option_id: 'option-a',
        accepted_at_seq: 2,
      });
    }

    const after = new VoteLedger(new FileVoteStore(dir));
    expect(after.load()).toEqual([]);
    expect(after.tally('poll-1', ['option-a']).total).toBe(3);
    expect(
      after.check('key-2', { poll_id: 'poll-1', member_id: 'member-2', option_id: 'option-a' })
        .kind,
    ).toBe('replay');
    expect(after.voteOf('poll-1', 'member-3')?.vote_id).toBe('vote-000003');
  });
});

describe('MemoryVoteStore', () => {
  test('keeps appended votes until cleared', () => {
    const store = new MemoryVoteStore();
    store.append(vote(1));
    expect(store.load()).toEqual({ votes: [vote(1)], warnings: [] });
    store.clear();
    expect(store.load().votes).toEqual([]);
    expect(store.kind).toBe('memory');
  });
});
