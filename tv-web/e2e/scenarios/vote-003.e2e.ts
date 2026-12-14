/**
 * test-plan/scenarios/VOTE-003.yaml: the poll opens exactly as the ad break
 * ends. order: both, so it runs twice: [a] arrival as_emitted, [b] arrival
 * reversed_within_tick (poll_open, seq 2, reaches the client first).
 */
import {
  countTestId,
  focusedTestId,
  isVisible,
  press,
  recorderLog,
  textOf,
  waitForFocus,
  waitForTestId,
  waitForText,
} from '../harness/dom';
import { e2eTest } from '../harness/session';
import type { Arrival } from '../harness/stack-client';

const VARIANTS: [string, Arrival][] = [
  ['a', 'as_emitted'],
  ['b', 'reversed_within_tick'],
];

for (const [variant, arrival] of VARIANTS) {
  e2eTest(`VOTE-003: Poll opens exactly as the ad break ends [${variant}]`, async (t) => {
    const s = await t.startSession({ scenario: 'vote-003-poll-on-ad-break-end', arrival });
    const { page, stack } = s;
    // Preconditions: the ad break is playing.
    await waitForTestId(page, 'ad-overlay');

    // t+0ms ad_break_end and poll_open in one tick, in this variant's arrival order.
    const emitted = await s.advanceTo(0);
    expect(emitted.map((e) => [e.seq, e.type])).toEqual([
      [1, 'ad_break_end'],
      [2, 'poll_open'],
    ]);
    await waitForTestId(page, 'poll-panel');
    // ad_break_end
    expect(await countTestId(page, 'ad-overlay')).toBe(0);
    expect(await textOf(page, 'player-state')).toBe('playing');
    // poll_open: visible within one frame of ad-overlay being hidden, never with it (I1 checks
    // every DOM state). The two events are separate WebSocket messages: when the network splits
    // them across a frame they are applied in two renders, which the scenario allows ("within
    // one frame"), so this counts frames, not renders.
    const states = (await recorderLog(page)).states;
    const firstPoll = states.findIndex((st) => st.poll);
    const adGone = states.findIndex((st, i) => i > 0 && !st.ad && states[i - 1]!.ad);
    expect(adGone).toBeGreaterThan(0);
    expect(firstPoll).toBeGreaterThanOrEqual(adGone);
    expect(states[firstPoll]!.frame - states[adGone]!.frame).toBeLessThanOrEqual(1);
    for (const option of ['option-a', 'option-b', 'option-c']) {
      expect(await isVisible(page, `poll-option--${option}`)).toBe(true);
    }
    await waitForFocus(page, 'poll-option--option-a');
    expect(await textOf(page, 'poll-countdown')).toBe('0:30'); // closes at t+30000ms, server clock at t+0ms
    expect(await countTestId(page, 'poll-panel')).toBe(1);

    // t+2000ms DOWN
    await s.advanceTo(2000);
    await press(page, 'ArrowDown');
    expect(await focusedTestId(page)).toBe('poll-option--option-b');

    // t+2100ms OK
    await s.advanceTo(2100);
    await press(page, 'Enter');
    await waitForText(page, 'poll-vote-status', 'Voted');
    const statuses = (await recorderLog(page)).voteStatuses
      .map((v) => v.text)
      .filter((v) => v !== '');
    expect(statuses).toEqual(['Vote sent', 'Voted']);
    const votes = await stack.votes();
    expect(votes).toHaveLength(1);
    expect(votes[0]).toMatchObject({
      member_id: 'member-a',
      poll_id: 'poll-1',
      option_id: 'option-b',
    });

    // t+30000ms poll_close: results; options can no longer be selected; focus on a visible element.
    await s.advanceTo(30000);
    await waitForText(page, 'poll-results-label', 'Results');
    const optionTags = await page.$$eval('[data-testid^="poll-option--"]', (els) =>
      els.map((el) => el.tagName),
    );
    expect(optionTags).toEqual(['DIV', 'DIV', 'DIV']);
    const focused = await focusedTestId(page);
    expect(focused).not.toBeNull();
    expect(await isVisible(page, focused!)).toBe(true);
  });
}
