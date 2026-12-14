/**
 * test-plan/scenarios/SYNC-003.yaml: a duplicated event appears once in the
 * feed and changes the score once.
 */
import {
  countTestId,
  nextFrame,
  recorderLog,
  textOf,
  waitForTestId,
  waitForText,
} from '../harness/dom';
import { e2eTest } from '../harness/session';

e2eTest(
  'SYNC-003: A duplicated event appears once in the feed and changes the score once',
  async (t) => {
    const s = await t.startSession({ scenario: 'full-match-demo' });
    const { page, stack } = s;
    const goalAnnouncements = async () =>
      (await recorderLog(page)).announcements.filter((a) => a.text.startsWith('Goal'));

    // t+0ms match_start
    await s.advanceTo(0);
    await waitForTestId(page, 'feed-item--evt-0001');
    expect(await countTestId(page, 'feed-item--evt-0001')).toBe(1);

    // t+754000ms goal
    await s.advanceTo(754_000);
    await waitForText(page, 'score-home', '1');
    expect(await textOf(page, 'score-away')).toBe('0');
    expect(await countTestId(page, 'feed-item--evt-0002')).toBe(1);
    expect((await goalAnnouncements()).map((a) => a.text)).toEqual([
      'Goal for Lumen Bay Lanterns, A. Brightwater. Lumen Bay Lanterns 1, Ironvale Foxes 0.',
    ]);

    // t+760000ms inject_duplicate evt-0002: wait until the client has RECEIVED the second copy
    // (a WebSocket frame), let it paint, then check that nothing changed.
    await s.advanceTo(760_000);
    await stack.injectDuplicate('evt-0002');
    await s.waitForFrames('"evt-0002"', 2);
    await nextFrame(page);
    await nextFrame(page);
    expect(await textOf(page, 'score-home')).toBe('1');
    expect(await countTestId(page, 'feed-item--evt-0002')).toBe(1);
    expect(await goalAnnouncements()).toHaveLength(1);
  },
);
