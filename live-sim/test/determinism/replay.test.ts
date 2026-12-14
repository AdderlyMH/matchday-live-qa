import { createHash } from 'node:crypto';
import { ManualClock } from '../../src/clock/clock';
import { MatchEngine } from '../../src/engine/engine';
import { shippedScenario } from '../helpers/fixtures';
import { FULL_MATCH, VOTE_003 } from '../helpers/server';

const REPLAYS = 100;
const POLL_DURING_AD = 'poll-during-ad-break';

/** Step sizes (virtual ms per advance) cycled across replays. Fixed list: no randomness. */
const STEP_SIZES = [101, 997, 1_000, 30_000, 60_000, 754_000, 86_400_000];

/**
 * Plays a scenario to the end, advancing `step` ms at a time, and hashes the
 * complete event log. The scenario file is read again on each replay.
 */
function replayHash(scenarioName: string, step: number): string {
  const engine = new MatchEngine(new ManualClock(), shippedScenario(scenarioName));
  engine.start();
  while (engine.pending() > 0) engine.advance(step);
  return createHash('sha256').update(JSON.stringify(engine.events())).digest('hex');
}

describe('determinism', () => {
  test.each([FULL_MATCH, VOTE_003, POLL_DURING_AD])(
    'R-04: %s replayed 100 times gives the same event log hash every time, whatever the step size',
    (scenarioName) => {
      const hashes = Array.from({ length: REPLAYS }, (_, i) =>
        replayHash(scenarioName, STEP_SIZES[i % STEP_SIZES.length]!),
      );
      expect(hashes).toHaveLength(REPLAYS);
      expect(new Set(hashes)).toEqual(new Set([hashes[0]]));
    },
  );

  test('the two scenarios give different logs (the hash is not trivially constant)', () => {
    expect(replayHash(FULL_MATCH, 60_000)).not.toBe(replayHash(VOTE_003, 60_000));
  });
});
