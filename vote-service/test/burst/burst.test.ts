import type { StoredVote } from '../../src/store/store';
import type { TallyMessage, VoteServiceMessage } from '../../src/messages';
import { startLiveSim, startVoteService, VOTE_003 } from '../helpers/stack';
import type { HttpResult, LiveSimHandle, VoteHandle } from '../helpers/stack';

const OPTIONS = ['option-a', 'option-b', 'option-c'] as const;

interface Ballot {
  member: string;
  option: string;
  key: string;
}

function ballots(count: number): Ballot[] {
  return Array.from({ length: count }, (_, i) => ({
    member: `member-${String(i).padStart(5, '0')}`,
    option: OPTIONS[(i * 7) % 3]!,
    key: `burst-key-${i}`,
  }));
}

/** Runs `tasks` with at most `limit` in flight; results keep the task order. */
async function pool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array<T>(tasks.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]!();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
  return results;
}

/** Seeded PRNG (mulberry32): the shuffles are different from each other but the same on every run. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const random = seeded(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function countsOf(votes: readonly { option_id: string }[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(OPTIONS.map((o) => [o, 0]));
  for (const v of votes) counts[v.option_id] = (counts[v.option_id] ?? 0) + 1;
  return counts;
}

/**
 * This test sends 2,200 real HTTP requests. It takes about 1.5 s on a quiet
 * machine, but under load it went past Jest's default 5 s (the file took 9.9 s
 * once, while a Gradle build ran). 30 s only bounds a hang; it prints its duration so a
 * real slowdown stays visible. Other tests keep the default timeout.
 */
const BURST_HANG_BOUND_MS = 30_000;

const isTally = (m: VoteServiceMessage): m is TallyMessage => m.type === 'tally';

describe('burst of votes at poll open', () => {
  let live: LiveSimHandle;
  let votes: VoteHandle;

  beforeEach(async () => {
    live = await startLiveSim();
    votes = await startVoteService(live.url);
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);
  });

  afterEach(async () => {
    await votes.close();
    await live.close();
  });

  test(
    'R-09, R-03: 2,000 members vote with 100 requests in flight, 200 retried with the same key: every vote counted once',
    async () => {
      const started = performance.now();
      const tally = await votes.tallyClient();
      const all = ballots(2000);
      // Each of the first 200 ballots is sent twice; the retry is queued 50 places later.
      const queue: Ballot[] = [];
      all.forEach((ballot, i) => {
        queue.push(ballot);
        if (i >= 50 && i - 50 < 200) queue.push(all[i - 50]!);
      });
      expect(queue).toHaveLength(2200);

      const responses: HttpResult[] = await pool(
        queue.map((b) => () => votes.vote('poll-1', b.member, b.option, b.key)),
        100,
      );

      const statuses = responses.reduce<Record<number, number>>((acc, r) => {
        acc[r.status] = (acc[r.status] ?? 0) + 1;
        return acc;
      }, {});
      expect(statuses).toEqual({ 201: 2000, 200: 200 });

      const view = await votes.poll('poll-1');
      expect(view.total).toBe(2000);
      expect(view.version).toBe(2000);
      const log = (await votes.get<{ votes: StoredVote[] }>('/control/votes')).body.votes;
      expect(log).toHaveLength(2000);
      expect(new Set(log.map((v) => v.member_id)).size).toBe(2000);
      expect(view.counts).toEqual(countsOf(log));
      expect(view.counts).toEqual(countsOf(all.map((b) => ({ option_id: b.option }))));

      await live.post('/control/advance', { ms: 30_000 });
      await votes.waitForSeq(3);
      const final = await tally.waitFor(
        (m): m is TallyMessage => isTally(m) && m.final === true,
        'final tally',
      );
      expect({ counts: final.counts, total: final.total, version: final.version }).toEqual({
        counts: view.counts,
        total: view.total,
        version: view.version,
      });

      // Coalescing: far fewer tally messages than votes, and versions never go down.
      const tallies = tally.messages.filter(isTally);
      expect(tallies.length).toBeLessThan(2000);
      const versions = tallies.map((t) => t.version);
      expect(versions).toEqual([...versions].sort((a, b) => a - b));
      // Printed so a real slowdown shows in every run, even though the bound below is loose.
      console.log(`R-09 burst: 2,200 requests took ${Math.round(performance.now() - started)} ms`);
    },
    BURST_HANG_BOUND_MS,
  );

  test('R-09: the same votes in 5 different orders give the same counts', async () => {
    const base = ballots(500);
    const results: Record<string, number>[] = [];
    for (let order = 0; order < 5; order++) {
      if (order > 0) {
        const run = await live.load(VOTE_003); // a new run: start from zero
        await votes.resyncAfterNewRun(run);
        await live.post('/control/advance', { ms: 0 });
        await votes.waitForSeq(2, run);
      }
      const sequence = shuffled(base, order + 1);
      if (order > 0) expect(sequence.map((b) => b.member)).not.toEqual(base.map((b) => b.member));
      await pool(
        sequence.map((b) => () => votes.vote('poll-1', b.member, b.option, b.key)),
        50,
      );
      const view = await votes.poll('poll-1');
      expect(view.total).toBe(500);
      results.push(view.counts);
    }
    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
  });
});
