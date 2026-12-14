/**
 * test-plan/scenarios/VOTE-005.yaml: a poll that opens during an ad break
 * stays hidden until the ad ends (live-sim scenario poll-during-ad-break).
 * The recorder's I1 checks that poll-panel is never present with ad-overlay.
 */
import {
  countTestId,
  nextFrame,
  recorderLog,
  textOf,
  waitForFocus,
  waitForGone,
  waitForTestId,
} from '../harness/dom';
import { e2eTest } from '../harness/session';

e2eTest(
  'VOTE-005: A poll that opens during an ad break stays hidden until the ad ends',
  async (t) => {
    const s = await t.startSession({ scenario: 'poll-during-ad-break' });
    const { page } = s;
    await waitForTestId(page, 'ad-overlay');

    // t+0ms poll_open while the ad plays: once the client has received it and painted, the panel is still hidden.
    const opened = await s.advanceTo(0);
    expect(opened.map((e) => e.type)).toEqual(['poll_open']);
    await s.waitForFrames('"poll_open"');
    await nextFrame(page);
    await nextFrame(page);
    expect(await countTestId(page, 'ad-overlay')).toBe(1);
    expect(await countTestId(page, 'poll-panel')).toBe(0);
    expect(await textOf(page, 'player-state')).toBe('ad');

    // t+5000ms ad_break_end: the poll shows within one frame of the ad going.
    await s.advanceTo(5000);
    await waitForGone(page, 'ad-overlay');
    await waitForTestId(page, 'poll-panel');
    await waitForFocus(page, 'poll-option--option-a');
    const states = (await recorderLog(page)).states;
    const adGone = states.findIndex((st, i) => i > 0 && !st.ad && states[i - 1]!.ad);
    const firstPoll = states.findIndex((st) => st.poll);
    expect(firstPoll).toBeGreaterThanOrEqual(adGone);
    expect(states[firstPoll]!.frame - states[adGone]!.frame).toBeLessThanOrEqual(1);
  },
);
