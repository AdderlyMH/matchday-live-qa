/**
 * test-plan/scenarios/FOCUS-001.yaml: focus follows the poll through open,
 * navigation, Back, close and dismiss, and is never lost. focusedTestId is
 * checked after every key; the recorder (I2) checks after every DOM change.
 */
import {
  focusedTestId,
  isVisible,
  press,
  waitForFocus,
  waitForGone,
  waitForText,
} from '../harness/dom';
import { e2eTest } from '../harness/session';

e2eTest(
  'FOCUS-001: Focus follows the poll through open, navigation, Back, close and dismiss, and is never lost',
  async (t) => {
    const s = await t.startSession({ scenario: 'vote-003-poll-on-ad-break-end' });
    const { page } = s;
    // Precondition: the ad break is playing and focus is on feed-list.
    expect(await focusedTestId(page)).toBe('feed-list');
    const url = page.url();

    // t+0ms ad_break_end and poll_open (one tick): focus is on a visible element, then on the first option.
    await s.advanceTo(0);
    await waitForFocus(page, 'poll-option--option-a');
    expect(await focusedTestId(page)).toBe('poll-option--option-a');
    expect(await isVisible(page, 'poll-option--option-a')).toBe(true);

    // t+2000ms DOWN
    await s.advanceTo(2000);
    await press(page, 'ArrowDown');
    expect(await focusedTestId(page)).toBe('poll-option--option-b');

    // t+2100ms DOWN
    await s.advanceTo(2100);
    await press(page, 'ArrowDown');
    expect(await focusedTestId(page)).toBe('poll-option--option-c');

    // t+2200ms UP
    await s.advanceTo(2200);
    await press(page, 'ArrowUp');
    expect(await focusedTestId(page)).toBe('poll-option--option-b');

    // t+2300ms BACK (Backspace): still on the match screen, focus on feed-list.
    await s.advanceTo(2300);
    await press(page, 'Backspace');
    expect(page.url()).toBe(url);
    expect(await isVisible(page, 'app-root')).toBe(true);
    expect(await focusedTestId(page)).toBe('feed-list');
    expect(await isVisible(page, 'feed-list')).toBe(true);

    // t+30000ms poll_close: results, focus on poll-dismiss.
    await s.advanceTo(30_000);
    await waitForText(page, 'poll-results-label', 'Results');
    await waitForFocus(page, 'poll-dismiss');
    expect(await focusedTestId(page)).toBe('poll-dismiss');

    // t+30100ms OK on poll-dismiss: the panel goes, focus on feed-list.
    await s.advanceTo(30_100);
    await press(page, 'Enter');
    await waitForGone(page, 'poll-panel');
    expect(await focusedTestId(page)).toBe('feed-list');
  },
);
