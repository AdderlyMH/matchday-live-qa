/**
 * test-plan/scenarios/PARITY-001.yaml: overlay.v2 flips v1 -> v2 -> v1 during
 * an ad break while a poll waits to open as the ad ends, then to v2 again
 * while the poll is open and focused (live-sim parity-001-overlay-flip-mid-ad;
 * the flips are timeline events). Each state is recorded with the parity
 * trace (one step per advance) and compared, before and after each flip, by
 * the parity comparer with test-plan/parity/allowed-differences.yaml.
 */
import type { TraceStep } from '@matchday/parity';
import type { Page } from 'puppeteer';
import type { DomContract } from '../harness/dom-contract';
import {
  focusedTestId,
  recorderLog,
  waitForFocus,
  waitForGone,
  waitForTestId,
} from '../harness/dom';
import { WAIT_MS } from '../harness/env';
import { contractDifferences } from '../harness/parity-rules';
import { e2eTest } from '../harness/session';

const stateOf = (step: TraceStep): DomContract => ({
  overlayVersion: step.overlayVersion,
  order: step.order,
  elements: step.elements,
  focus: step.focus,
  announcer: step.announcer,
});

async function waitForOverlay(page: Page, version: '1' | '2'): Promise<void> {
  await page.waitForFunction(
    (v) =>
      document.querySelector('[data-testid="app-root"]')?.getAttribute('data-overlay-version') ===
      v,
    { timeout: WAIT_MS },
    version,
  );
}

/** A flip changes nothing but the overlay: no focus move, no announcement, no request, no socket, no violation. */
function expectQuietFlip(step: TraceStep, focus: string): void {
  expect({
    focusPath: step.focusPath,
    announced: step.announced,
    requests: step.requests,
    connections: step.connections,
    invariants: step.invariants,
  }).toEqual({
    focusPath: [focus],
    announced: [],
    requests: [],
    connections: [],
    invariants: { I1: 0, I2: 0, I3: 0, I4: 0 },
  });
}

e2eTest(
  'PARITY-001: The overlay flag flips v1 to v2 to v1 during an ad break and nothing a member sees changes',
  async (t) => {
    const s = await t.startSession({ scenario: 'parity-001-overlay-flip-mid-ad' });
    const { page } = s;
    const tracer = s.parity!;
    // Preconditions: overlay v1, the ad break playing, focus on feed-list.
    await waitForTestId(page, 'ad-overlay');
    await waitForOverlay(page, '1');
    expect(await focusedTestId(page)).toBe('feed-list');

    // t+2000ms flag_change overlay.v2 on (mid ad break).
    expect((await s.advanceTo(2000)).map((e) => e.type)).toEqual(['flag_change']);
    await waitForOverlay(page, '2');
    // t+4000ms flag_change overlay.v2 off: the kill switch, still mid ad break.
    expect((await s.advanceTo(4000)).map((e) => e.type)).toEqual(['flag_change']);
    await waitForOverlay(page, '1');
    // t+6000ms ad_break_end and poll_open in one tick.
    expect((await s.advanceTo(6000)).map((e) => e.type)).toEqual(['ad_break_end', 'poll_open']);
    await waitForGone(page, 'ad-overlay');
    await waitForTestId(page, 'poll-panel');
    await waitForFocus(page, 'poll-option--option-a');
    // t+8000ms flag_change overlay.v2 on, while the poll is open and focused.
    expect((await s.advanceTo(8000)).map((e) => e.type)).toEqual(['flag_change']);
    await waitForOverlay(page, '2');

    const { steps } = await tracer.finish();
    expect(steps.map((st) => [st.label, st.overlayVersion])).toEqual([
      ['launch', '1'],
      ['advance t+2000ms: flag_change', '2'],
      ['advance t+4000ms: flag_change', '1'],
      ['advance t+6000ms: ad_break_end, poll_open', '1'],
      ['advance t+8000ms: flag_change', '2'],
    ]);
    const [launch, toV2, toV1, pollOpen, toV2Again] = steps as [
      TraceStep,
      TraceStep,
      TraceStep,
      TraceStep,
      TraceStep,
    ];

    // Each flip really swaps the drawn overlay, not only the attribute: v2 draws inside its layer
    // element (AD-002), v1 does not.
    const layerPath = (st: TraceStep, id: string) => st.elements[id]?.path;
    expect([launch, toV2, toV1].map((st) => layerPath(st, 'ad-overlay'))).toEqual([
      'app-root/main',
      'app-root/main>div',
      'app-root/main',
    ]);
    expect([pollOpen, toV2Again].map((st) => layerPath(st, 'poll-panel'))).toEqual([
      'app-root/main',
      'app-root/main>div',
    ]);

    // Each flip: the same visible state, element by element, except the allowed differences.
    expect(contractDifferences(stateOf(launch), stateOf(toV2))).toEqual([]);
    expect(stateOf(toV1)).toEqual(stateOf(launch)); // back on v1: exactly the state before the first flip
    // Two seconds of virtual time pass between t+6000ms and t+8000ms: the countdown (server clock,
    // not the overlay) must read exactly 0:30 then 0:28. Everything else must be equal.
    expect(pollOpen.elements['poll-countdown']?.text).toBe('0:30');
    expect(toV2Again.elements['poll-countdown']?.text).toBe('0:28');
    const beforeFlip = structuredClone(stateOf(pollOpen));
    beforeFlip.elements['poll-countdown']!.text = '0:28';
    expect(contractDifferences(beforeFlip, stateOf(toV2Again))).toEqual([]);
    for (const st of [launch, toV2, toV1]) {
      expect(st.elements['ad-overlay']?.visible).toBe(true);
      expect(st.elements['player-state']?.text).toBe('ad');
      expect(st.elements['poll-panel']).toBeUndefined();
    }
    expectQuietFlip(toV2, 'feed-list');
    expectQuietFlip(toV1, 'feed-list');
    expectQuietFlip(toV2Again, 'poll-option--option-a');
    expect(toV2Again.elements['poll-panel']?.visible).toBe(true);

    // The poll still opens exactly when the ad ends: within one frame, never with the ad (I1).
    const log = await recorderLog(page);
    // From the first painted ad on (before it the page waited for its snapshot), the ad changes once:
    // when it ends at t+6000ms. The flips never took it down, not even for one DOM state.
    const fromAd = log.states.slice(log.states.findIndex((st) => st.ad));
    const adChanges = fromAd.filter((st, i) => i > 0 && st.ad !== fromAd[i - 1]!.ad);
    expect(adChanges.map((st) => st.ad)).toEqual([false]);
    const adGone = log.states.findIndex((st, i) => i > 0 && !st.ad && log.states[i - 1]!.ad);
    const firstPoll = log.states.findIndex((st) => st.poll);
    expect(firstPoll).toBeGreaterThanOrEqual(adGone);
    expect(log.states[firstPoll]!.frame - log.states[adGone]!.frame).toBeLessThanOrEqual(1);
    // Focus moved exactly once over the flips (feed-list -> the first option); one announcement.
    const focus = steps
      .slice(1)
      .flatMap((st) => st.focusPath)
      .filter((f, i, all) => i === 0 || f !== all[i - 1]);
    expect(focus).toEqual(['feed-list', 'poll-option--option-a']);
    expect(steps.flatMap((st) => st.announced)).toEqual(['Poll open: Who will score next?']);
    expect(pollOpen.announced).toEqual(['Poll open: Who will score next?']);
  },
  { trace: true },
);
