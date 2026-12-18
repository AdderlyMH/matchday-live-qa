/**
 * CH-101: a TV whose clock is wrong shows the same match as one whose clock is right.
 *
 * Risk:       R-05 (device clock skew: countdowns shown wrongly, valid events rejected).
 * Hypothesis: with the device clock +5 min, -5 min and +1 h off, tv-web shows
 *             exactly what an unskewed device shows at the same server time:
 *             match clock, period, score, ad break, the poll's countdown, when
 *             the poll opens and closes, and the same feed in the same order; a
 *             vote just before the close is counted. tv-web reads server time
 *             only (snapshot, event times, GET /time) and a monotonic clock,
 *             never the device's wall clock (tv-web/src/logic/server-clock.ts).
 * Fault:      the device clock (Date, Date.now, Date(), performance.timeOrigin)
 *             patched before tv-web's first script (CH-100 proves the patch).
 * Expected:   at each fixed virtual time of full-match-demo (kick-off, 10:00,
 *             the first goal, half time, the poll's open, 15 s left, 1 s left,
 *             its close, the second half, the second goal) the screen of every
 *             skewed device equals the unskewed one; the poll is open at
 *             2 789 000 ms (0:01) and closed with results at 2 790 000 ms on
 *             every device; the vote at 2 775 000 ms is Voted and counted.
 * A failure means: tv-web reads the device clock somewhere it should read
 *             server time (product, R-05); or the screen was read before the
 *             page had the server time (test: the settle condition).
 */
import { press, recorderLog, waitForFocus, waitForText } from '@matchday/tv-web-e2e';
import type { Session } from '@matchday/tv-web-e2e';
import { measuredSkew, readPageClock } from '../src/browser/clock-skew';
import { browserStackFromEnv, browserTest } from '../src/browser/harness';
import type { BrowserTestContext } from '../src/browser/harness';
import { advanceAndSettle, readScreen } from '../src/browser/page';
import type { Screen } from '../src/browser/page';
import { Experiment } from '../src/harness/experiment';

/** Virtual times of full-match-demo at which the screen is read. */
const TIMES = [
  0, 600_000, 754_000, 2_700_000, 2_760_000, 2_775_000, 2_789_000, 2_790_000, 3_600_000, 4_980_000,
];
const VOTE_AT = 2_775_000;
const DEVICES: [string, number][] = [
  ['+5 min', 5 * 60_000],
  ['-5 min', -5 * 60_000],
  ['+1 h', 3_600_000],
];

const ex = new Experiment({
  id: 'CH-101',
  risk: 'R-05',
  hypothesis:
    'With the device clock +5 min, -5 min, +1 h off, tv-web shows the same countdown, match clock and poll open/close as an unskewed device at the same server time; no event rejected or reordered.',
  fault:
    'device clock patched before tv-web loads (Date, Date.now, Date(), performance.timeOrigin)',
});
const stack = browserStackFromEnv();

beforeAll(() => ex.assertClean());

interface Played {
  screens: Screen[];
  feed: string[];
  voteStatuses: string[];
  counted: number;
  skew: Record<string, number> | null;
}

async function play(t: BrowserTestContext, label: string, skewMs: number): Promise<Played> {
  const member = `ch101-${label.replace(/[^a-z0-9]+/gi, '')}`;
  const s: Session = await t.open({ scenario: 'full-match-demo', member, skewMs });
  const skew = skewMs === 0 ? null : measuredSkew(await readPageClock(s.page), skewMs, 1_500);
  const screens: Screen[] = [];
  for (const at of TIMES) {
    await advanceAndSettle(s, at);
    screens.push(await readScreen(s.page));
    if (at === VOTE_AT) {
      await waitForFocus(s.page, 'poll-option--option-a');
      await press(s.page, 'Enter');
      await waitForText(s.page, 'poll-vote-status', 'Voted');
    }
  }
  const log = await recorderLog(s.page);
  const feed = await s.page.$$eval('[data-testid^="feed-item--"]', (els) =>
    els.map((el) => el.getAttribute('data-testid') ?? ''),
  );
  const votes = (await s.stack.votes()).filter((v) => v.member_id === member);
  return {
    screens,
    feed,
    voteStatuses: log.voteStatuses.map((v) => v.text).filter((v) => v !== ''),
    counted: votes.length,
    skew,
  };
}

browserTest(
  'CH-101: a device clock +5 min, -5 min or +1 h off shows the same countdown, match clock and poll as an unskewed device',
  stack,
  async (t) => {
    const baseline = await play(t, 'none', 0);
    ex.note(
      'baseline',
      baseline.screens.map((sc, i) => ({ at: TIMES[i], ...sc })),
    );

    // The baseline itself is what the product rules say (VOTE-003, SYNC-001, R-13).
    const at = (ms: number) => baseline.screens[TIMES.indexOf(ms)];
    expect(at(2_760_000)).toMatchObject({
      poll: true,
      countdown: '0:30',
      ad: false,
      results: false,
    });
    expect(at(2_775_000)).toMatchObject({ poll: true, countdown: '0:15' });
    expect(at(2_789_000)).toMatchObject({ poll: true, countdown: '0:01', results: false });
    expect(at(2_790_000)).toMatchObject({ poll: true, results: true });
    expect(at(600_000)?.clock).toBe('10:00');
    expect(baseline.voteStatuses).toEqual(['Vote sent', 'Voted']);
    expect(baseline.counted).toBe(1);

    const differences: Record<string, number> = {};
    for (const [label, skewMs] of DEVICES) {
      const skewed = await play(t, label, skewMs);
      ex.note(`skew_${label}`, skewed.skew);
      differences[label] = skewed.screens.filter(
        (sc, i) => JSON.stringify(sc) !== JSON.stringify(baseline.screens[i]),
      ).length;
      expect({ device: label, screens: skewed.screens }).toEqual({
        device: label,
        screens: baseline.screens,
      });
      expect(skewed.feed).toEqual(baseline.feed);
      expect(skewed.voteStatuses).toEqual(['Vote sent', 'Voted']);
      expect(skewed.counted).toBe(1);
    }
    ex.note('screens_read_per_device', TIMES.length);
    ex.note('screens_differing_from_baseline', differences);
    ex.note('feed_items', baseline.feed.length);
  },
);
