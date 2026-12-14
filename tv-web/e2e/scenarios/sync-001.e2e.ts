/**
 * test-plan/scenarios/SYNC-001.yaml: a member who opens the app mid-match sees
 * the right score, period and feed, with nothing replayed.
 */
import {
  countTestId,
  feedIds,
  isVisible,
  recorderLog,
  textOf,
  waitForGone,
  waitForTestId,
  waitForText,
} from '../harness/dom';
import { e2eTest } from '../harness/session';

e2eTest(
  'SYNC-001: A member who opens the app mid-match sees the right score, period and feed, with nothing replayed',
  async (t) => {
    // Precondition: live-sim is advanced to t+2730000ms BEFORE the app opens
    // (evt-0001 match_start, evt-0002 goal, evt-0003 half_time, evt-0004 ad_break_start).
    // t+2730000ms launch: startSession opens the app and waits until both sockets are up.
    const s = await t.startSession({ scenario: 'full-match-demo', startAt: 2_730_000 });
    const { page } = s;
    expect(await isVisible(page, 'app-root')).toBe(true);
    expect(await countTestId(page, 'connection-banner')).toBe(0);
    expect(await textOf(page, 'score-home')).toBe('1');
    expect(await textOf(page, 'score-away')).toBe('0');
    expect(await textOf(page, 'match-period')).toBe('Half time');
    expect(await textOf(page, 'match-clock')).toBe('45:00');
    expect(await isVisible(page, 'ad-overlay')).toBe(true);
    expect(await textOf(page, 'player-state')).toBe('ad');
    // No feed item for events before the join; nothing announced.
    expect(await feedIds(page)).toEqual([]);
    for (const id of ['evt-0001', 'evt-0002', 'evt-0003', 'evt-0004']) {
      expect(await countTestId(page, `feed-item--${id}`)).toBe(0);
    }
    expect((await recorderLog(page)).announcements).toEqual([]);

    // t+2760000ms ad_break_end and poll_open (same tick).
    await s.advanceTo(2_760_000);
    await waitForGone(page, 'ad-overlay');
    await waitForTestId(page, 'feed-item--evt-0005');
    expect(await countTestId(page, 'feed-item--evt-0005')).toBe(1);
    await waitForTestId(page, 'poll-panel');
    expect(await textOf(page, 'poll-question')).toBe('Who had the better first half?');
    await waitForTestId(page, 'feed-item--evt-0006');
    expect(await countTestId(page, 'feed-item--evt-0006')).toBe(1);

    // t+4980000ms the away goal (poll_close and match_resume are emitted on the way).
    await s.advanceTo(4_980_000);
    await waitForText(page, 'score-away', '1');
    expect(await textOf(page, 'score-home')).toBe('1');
    await waitForText(page, 'match-period', 'Second half');
    expect(await countTestId(page, 'feed-item--evt-0009')).toBe(1);
    const goals = (await recorderLog(page)).announcements.filter((a) => a.text.startsWith('Goal'));
    expect(goals.map((a) => a.text)).toEqual([
      'Goal for Ironvale Foxes, K. Ostrander. Lumen Bay Lanterns 1, Ironvale Foxes 1.',
    ]);
    const ids = await feedIds(page);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id >= 'evt-0005')).toBe(true);
  },
);
