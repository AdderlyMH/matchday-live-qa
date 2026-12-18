/**
 * CH-100: the browser harness probe. It proves the two things every browser
 * experiment (CH-101 to CH-106) relies on, in real Chrome against the real
 * stack, so a browser experiment's result can be trusted.
 *
 * Risk:       R-05 (device clock skew) as a precondition; the harness itself.
 * Hypothesis: (1) the clock skew patch runs before tv-web's first script, and
 *             in tv-web's own page Date.now(), new Date(), Date() and
 *             performance.timeOrigin + performance.now() all read the device
 *             clock off by the offset (+5 min, -5 min, +1 h), while the
 *             unpatched page reads the real clock; (2) tv-web's /live-sim and
 *             /vote traffic goes through Toxiproxy: a latency toxic on each
 *             proxy delays the page's own requests by at least that much.
 * Fault:      none for (1) beyond the skew; for (2) latency 600 ms upstream on
 *             each proxy in turn.
 * Expected:   every clock source within 1.5 s of the offset (Date() within
 *             2.5 s: whole seconds); the probe says readyState 'loading' and no
 *             script before it; requests take < 600 ms without the toxic and
 *             >= 600 ms with it.
 * A failure means: the skew experiments would not test what they claim
 *             (test: the patch runs too late or misses a clock), or the browser
 *             bypasses Toxiproxy (test: the preview targets are wrong). Fix the
 *             harness before reading any other browser result.
 */
import { WAIT_MS } from '@matchday/tv-web-e2e';
import type { Page } from 'puppeteer';
import { browserStackFromEnv, browserTest } from '../src/browser/harness';
import { measuredSkew, readPageClock } from '../src/browser/clock-skew';
import { Experiment } from '../src/harness/experiment';
import { LIVE_PROXY, VOTE_PROXY } from '../src/stack/stack';
import { withToxics } from '../src/toxiproxy/guard';

const SKEWS: [string, number][] = [
  ['none', 0],
  ['+5 min', 5 * 60_000],
  ['-5 min', -5 * 60_000],
  ['+1 h', 3_600_000],
];
const LATENCY_MS = 600;

const ex = new Experiment({
  id: 'CH-100',
  risk: 'R-05 (precondition)',
  hypothesis:
    'The skew patch runs before tv-web and every wall-clock source in the page reads the offset; tv-web reaches both services only through Toxiproxy.',
  fault: `device clock +5 min, -5 min, +1 h; latency ${LATENCY_MS} ms on each proxy in turn`,
});
const stack = browserStackFromEnv();

beforeAll(() => ex.assertClean());

/** Times a request the page itself makes (same origin, through the preview). */
function timedFetch(page: Page, path: string): Promise<number> {
  return page.evaluate(async (url) => {
    const start = performance.now();
    const response = await fetch(url, { cache: 'no-store' });
    await response.text();
    return performance.now() - start;
  }, path);
}

browserTest('CH-100: the clock skew reaches tv-web before its first script', stack, async (t) => {
  const measured: Record<string, Record<string, number>> = {};
  for (const [name, offset] of SKEWS) {
    const s = await t.open({ scenario: 'vote-003-poll-on-ad-break-end', skewMs: offset });
    const reading = await readPageClock(s.page);
    measured[name] = measuredSkew(reading, offset, 1_500);
    if (offset === 0) {
      expect(reading.probe).toBeNull();
    } else {
      expect(reading.probe).toEqual({ offsetMs: offset, readyState: 'loading', scriptsBefore: 0 });
    }
  }
  ex.note('measured_skew_ms', measured);
});

browserTest(
  'CH-100: tv-web reaches live-sim and vote-service only through Toxiproxy',
  stack,
  async (t) => {
    const s = await t.open({ scenario: 'vote-003-poll-on-ad-break-end' });
    const timings: Record<string, { without: number; with: number }> = {};
    for (const [proxy, path] of [
      [LIVE_PROXY, '/live-sim/time'],
      [VOTE_PROXY, '/vote/health'],
    ] as const) {
      const without = await timedFetch(s.page, path);
      const withToxic = await withToxics(ex.toxiproxy, async (scope) => {
        await scope.add(proxy, {
          name: `ch100-latency-${proxy}`,
          type: 'latency',
          stream: 'upstream',
          attributes: { latency: LATENCY_MS },
        });
        return timedFetch(s.page, path);
      });
      timings[proxy] = { without: Math.round(without), with: Math.round(withToxic) };
      expect(without).toBeLessThan(LATENCY_MS);
      expect(withToxic).toBeGreaterThanOrEqual(LATENCY_MS);
      expect(withToxic).toBeLessThan(WAIT_MS);
    }
    ex.note('request_ms', timings);
  },
);
