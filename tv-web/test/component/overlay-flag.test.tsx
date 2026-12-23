/**
 * overlay.v2 selects the rewritten overlay (R-07); v1 is the default and the
 * kill switch (R-06). The flag is read on every render from the store's
 * current flags, so a flag_change swaps the overlay at the next frame, mid
 * ad break or mid poll, and the swap loses nothing: the ad break, the poll
 * waiting to open, the focused element, a vote in flight, the announcer.
 */
import userEvent from '@testing-library/user-event';
import { accepted } from '../helpers/fake-http';
import { AD_BREAK_END, event, msg, POLL_CLOSE, POLL_OPEN, snapshot } from '../helpers/fixtures';
import { settle } from '../helpers/harness';
import { renderApp } from '../helpers/render';
import { contract, contractDifferences } from '../helpers/contract';

const user = () => userEvent.setup({ delay: null });
const flip = (seq: number, enabled: boolean) =>
  msg.event(event(seq, 'flag_change', { name: 'overlay.v2', enabled }));
const version = () =>
  document.querySelector('[data-testid="app-root"]')?.getAttribute('data-overlay-version');
const layer = () => document.querySelector('.overlay-layer');

describe('which overlay is drawn', () => {
  test('R-07: v1 by default: data-overlay-version="1", no v2 layer', async () => {
    const app = renderApp();
    await app.connect();
    expect(version()).toBe('1');
    expect(layer()).toBeNull();
    expect(app.byId('ad-overlay')).toBeTruthy();
  });

  test('R-07: overlay.v2 on in the snapshot draws v2', async () => {
    const app = renderApp();
    await app.connect(snapshot({ flags: { 'overlay.v2': true } }));
    expect(version()).toBe('2');
    expect(layer()).not.toBeNull();
    expect(app.byId('ad-overlay').parentElement).toBe(layer());
  });

  test.each([
    ['an unknown flag (overlay.v3) on', { 'overlay.v3': true }],
    ['overlay.v2 off', { 'overlay.v2': false }],
  ])('R-07: %s means v1', async (_case, flags) => {
    const app = renderApp();
    await app.connect(snapshot({ flags }));
    expect(version()).toBe('1');
    expect(layer()).toBeNull();
  });

  test('before the first snapshot (no flags at all) the overlay is v1 and shows the banner', () => {
    const app = renderApp();
    expect(version()).toBe('1');
    expect(app.byId('connection-banner').textContent).toBe('Reconnecting...');
  });
});

describe('flipping overlay.v2 during a show (R-07, R-06)', () => {
  test('during an ad break, with a poll waiting to open: v1 -> v2 -> v1 keeps the ad on every commit, changes nothing a member sees, and the poll still opens in the commit the ad ends', async () => {
    const app = renderApp();
    await app.connect();
    const announcer = app.byId('announcer');
    const before = contract();
    expect(before.focus).toBe('feed-list');
    const start = app.frames.length;

    app.live(flip(1, true));
    expect(version()).toBe('2');
    const onV2 = contract();
    expect(contractDifferences(before, onV2)).toEqual([]);

    app.live(flip(2, false));
    expect(version()).toBe('1');
    expect(contractDifferences(contract(), onV2)).toEqual([]);
    expect(contract()).toEqual(before);

    // Every commit during the flips showed the ad and no poll; the announcer node was never replaced.
    expect(app.frames.slice(start).every((f) => f.ad && !f.poll)).toBe(true);
    expect(app.byId('announcer')).toBe(announcer);
    expect(announcer.textContent).toBe('');

    // The ad ends and the poll opens in one tick: one commit, poll shown, focus moves once.
    const beforeEnd = app.frames.length;
    app.live(
      msg.event(event(3, 'ad_break_end')),
      msg.event(event(4, 'poll_open', { poll_id: 'poll-1' })),
    );
    expect(app.frames.length - beforeEnd).toBe(1);
    expect(app.frames.at(-1)).toMatchObject({ ad: false, poll: true });
    expect(app.focused()).toBe('poll-option--option-a');
    expect(announcer.textContent).toBe('Poll open: Who will score next?');
  });

  test('a poll that opened behind the ad stays hidden through the flips and shows when the ad ends', async () => {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(event(1, 'poll_open', { poll_id: 'poll-1' })));
    app.live(flip(2, true));
    expect(app.maybe('poll-panel')).toBeNull();
    expect(app.byId('player-state').textContent).toBe('ad');
    app.live(flip(3, false));
    expect(app.maybe('poll-panel')).toBeNull();
    app.live(msg.event(event(4, 'ad_break_end')));
    expect(app.byId('poll-panel')).toBeTruthy();
    expect(app.focused()).toBe('poll-option--option-a');
    expect(app.frames.every((f) => !(f.ad && f.poll))).toBe(true);
  });

  test('while the poll is open: focus stays on the focused option, the vote in flight finishes, nothing is announced again', async () => {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    const announcer = app.byId('announcer');
    const keys = user();
    await keys.keyboard('{ArrowDown}');
    await keys.keyboard('{Enter}');
    expect(app.byId('poll-vote-status').textContent).toBe('Vote sent');
    const onV1 = contract();

    app.live(flip(3, true));
    expect(version()).toBe('2');
    expect(app.focused()).toBe('poll-option--option-b');
    expect(document.activeElement).toBe(app.byId('poll-option--option-b'));
    expect(contractDifferences(onV1, contract())).toEqual([]);
    expect(app.byId('announcer')).toBe(announcer);
    expect(announcer.textContent).toBe('Poll open: Who will score next?');

    // The answer to the vote sent under v1 arrives under v2.
    await app.step(async () => {
      app.harness.http.lastVote().respond(201, accepted('poll-1', 'option-b'));
      await settle();
    });
    expect(app.byId('poll-vote-status').textContent).toBe('Voted');
    expect(app.byId('poll-option--option-b').getAttribute('aria-pressed')).toBe('true');

    // Kill switch back to v1: still Voted, still focused, one vote sent in all.
    const onV2 = contract();
    app.live(flip(4, false));
    expect(version()).toBe('1');
    expect(contractDifferences(contract(), onV2)).toEqual([]);
    expect(app.focused()).toBe('poll-option--option-b');
    expect(app.harness.http.votePosts()).toHaveLength(1);
    expect(announcer.textContent).toBe('Poll open: Who will score next?');
  });

  test('while a poll is on screen, open or with its results, a flip changes the overlay that is drawn at once', async () => {
    // The drawn overlay, not data-overlay-version: the attribute follows the flag even when the overlay does not.
    const app = renderApp();
    await app.connect(snapshot({ flags: { 'overlay.v2': true } }));
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    expect(app.byId('poll-panel').closest('.overlay-layer')).not.toBeNull();

    app.live(flip(3, false));
    expect(app.byId('poll-panel').closest('.overlay-layer')).toBeNull();

    app.live(msg.event(event(4, 'poll_close', { poll_id: 'poll-1' }, 30_000)));
    expect(app.byId('poll-results-label').textContent).toBe('Results');
    app.live(flip(5, true));
    expect(app.byId('poll-panel').closest('.overlay-layer')).not.toBeNull();
  });

  test('D-pad keys keep working after a swap (the new elements are the focus targets)', async () => {
    const app = renderApp();
    await app.connect(snapshot({ flags: { 'overlay.v2': true } }));
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    app.live(flip(3, false));
    const keys = user();
    await keys.keyboard('{ArrowDown}{ArrowDown}');
    expect(app.focused()).toBe('poll-option--option-c');
    app.live(flip(4, true));
    await keys.keyboard('{ArrowUp}');
    expect(app.focused()).toBe('poll-option--option-b');
    await keys.keyboard('{Enter}');
    expect(app.harness.http.votePosts()[0]?.body).toEqual({
      member_id: 'member-a',
      option_id: 'option-b',
    });
  });

  test('results: focus on poll-dismiss survives a swap, and dismiss works on the other version', async () => {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN), msg.event(POLL_CLOSE));
    expect(app.focused()).toBe('poll-dismiss');
    app.live(flip(4, true));
    expect(app.focused()).toBe('poll-dismiss');
    await user().keyboard('{Enter}');
    expect(app.maybe('poll-panel')).toBeNull();
    expect(app.focused()).toBe('feed-list');
  });

  test('a reconnect snapshot with the flag off puts v1 back (the kill switch also works across a resume)', async () => {
    const app = renderApp();
    await app.connect(snapshot({ flags: { 'overlay.v2': true } }));
    expect(version()).toBe('2');
    await app.step(() => app.harness.liveSocket().drop(1006));
    expect(app.byId('connection-banner')).toBeTruthy();
    expect(version()).toBe('2');
    await app.step(async () => {
      app.harness.scheduler.advance(250);
      await app.harness.live.whenCount(2);
      app.harness.sendLive(msg.snapshot(snapshot({ flags: { 'overlay.v2': false } })));
      app.harness.paint();
    });
    expect(app.maybe('connection-banner')).toBeNull();
    expect(version()).toBe('1');
    expect(app.byId('ad-overlay')).toBeTruthy();
  });
});
