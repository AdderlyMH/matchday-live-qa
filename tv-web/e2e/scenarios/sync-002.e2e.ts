/**
 * test-plan/scenarios/SYNC-002.yaml: the connection drops while events keep
 * coming; after reconnecting the missed events appear once, in order.
 *
 * "disconnect" puts both switchable proxies DOWN (the member's network: every
 * open connection is cut and new ones are refused), then live-sim's
 * inject/disconnect drops the socket on its side too. "reconnect" puts the
 * proxies UP; the client reconnects on its own backoff.
 */
import {
  countTestId,
  feedIds,
  recorderLog,
  textOf,
  waitForGone,
  waitForTestId,
  waitForText,
} from '../harness/dom';
import { e2eTest } from '../harness/session';

e2eTest(
  'SYNC-002: The connection drops while events keep coming; after reconnecting the missed events appear once, in order',
  async (t) => {
    const s = await t.startSession({ scenario: 'full-match-demo' });
    const { page, stack, net } = s;

    // t+0ms match_start
    await s.advanceTo(0);
    await waitForText(page, 'match-period', 'First half');
    expect(await countTestId(page, 'feed-item--evt-0001')).toBe(1);
    // Mark the feed item's DOM node: if the feed were rebuilt, the new node would not carry the mark.
    await page.$eval('[data-testid="feed-item--evt-0001"]', (el) => {
      (el as HTMLElement & { e2eMark?: string }).e2eMark = 'kept';
    });
    const socketsBefore = s.webSocketUrls.length;

    // t+1000ms disconnect: the member's network goes down; then live-sim drops its sockets.
    await s.advanceTo(1000);
    await net.down();
    await stack.injectDisconnect();
    await waitForText(page, 'connection-banner', 'Reconnecting...');
    expect(await textOf(page, 'score-home')).toBe('0');
    expect(await textOf(page, 'match-period')).toBe('First half');

    // t+754000ms goal, while the client is offline (advanceTo waits until vote-service applied it).
    await s.advanceTo(754_000);
    expect(await textOf(page, 'score-home')).toBe('0');
    expect(await countTestId(page, 'feed-item--evt-0002')).toBe(0);
    expect(await textOf(page, 'connection-banner')).toBe('Reconnecting...');

    // t+2700000ms half_time and ad_break_start, still offline.
    await s.advanceTo(2_700_000);
    expect(await textOf(page, 'match-period')).toBe('First half');
    expect(await countTestId(page, 'ad-overlay')).toBe(0);

    // t+2700000ms reconnect: the network comes back.
    await net.up();
    await waitForGone(page, 'connection-banner');
    await waitForTestId(page, 'feed-item--evt-0004');

    // Resumed with since and run, not reset: every live-sim socket opened after the drop asked to resume
    // from seq 1 of this run, no feed item was removed, and evt-0001 is the same DOM node as before.
    const liveSockets = s.webSocketUrls
      .slice(socketsBefore)
      .filter((url) => url.includes('/live-sim/live'));
    expect(liveSockets.length).toBeGreaterThan(0);
    for (const url of liveSockets) {
      expect(new URL(url).searchParams.get('since')).toBe('1');
      expect(new URL(url).searchParams.get('run')).toBe(String(s.run));
    }
    expect((await recorderLog(page)).feedRemovals).toEqual([]);
    expect(
      await page.$eval(
        '[data-testid="feed-item--evt-0001"]',
        (el) => (el as HTMLElement & { e2eMark?: string }).e2eMark,
      ),
    ).toBe('kept');

    expect(await textOf(page, 'score-home')).toBe('1');
    expect(await textOf(page, 'match-period')).toBe('Half time');
    expect(await countTestId(page, 'ad-overlay')).toBe(1);
    expect(await textOf(page, 'player-state')).toBe('ad');
    for (const id of ['evt-0002', 'evt-0003', 'evt-0004']) {
      expect(await countTestId(page, `feed-item--${id}`)).toBe(1);
    }
    expect(await feedIds(page)).toEqual(['evt-0004', 'evt-0003', 'evt-0002', 'evt-0001']);
  },
);
