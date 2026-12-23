/**
 * The overlay.v2 flag reader (R-07, R-06): v2 only when the flag is exactly
 * true; missing, false, unknown or malformed means v1, the default and the
 * kill switch. Read from the store's current flags on every view, never
 * cached: a snapshot and a flag_change both change it at once.
 */
import { OVERLAY_V2_FLAG, overlayVersion } from '../../src/app/flags';
import { AD_BREAK_END, event, msg, POLL_OPEN, snapshot } from '../helpers/fixtures';
import { createHarness } from '../helpers/harness';

const flip = (seq: number, enabled: boolean) =>
  msg.event(event(seq, 'flag_change', { name: OVERLAY_V2_FLAG, enabled }));

describe('overlayVersion: the flag reader', () => {
  test('the flag is named overlay.v2', () => {
    expect(OVERLAY_V2_FLAG).toBe('overlay.v2');
  });

  test.each([
    ['missing (no flags at all)', {}, 1],
    ['missing (other flags only)', { 'polls.enabled': true }, 1],
    ['false', { 'overlay.v2': false }, 1],
    ['true', { 'overlay.v2': true }, 2],
    ['true, with other flags off', { 'overlay.v2': true, 'polls.enabled': false }, 2],
    ['an unknown neighbour (overlay.v3) on', { 'overlay.v3': true }, 1],
  ])('R-07: %s gives v%s', (_case, flags, expected) => {
    expect(overlayVersion(flags)).toBe(expected);
  });

  test('only the own property counts (a prototype key is not a flag)', () => {
    const flags = Object.create({ 'overlay.v2': true }) as Record<string, boolean>;
    expect(overlayVersion(flags)).toBe(1);
  });
});

describe('overlay version in the store view (no value cached at startup, R-06)', () => {
  test('default: v1 when the snapshot does not mention the flag', async () => {
    const h = createHarness();
    await h.connect();
    expect(h.store.getView().overlayVersion).toBe(1);
  });

  test('a snapshot with overlay.v2 on gives v2', async () => {
    const h = createHarness();
    await h.connect(snapshot({ flags: { 'overlay.v2': true } }));
    expect(h.store.getView().overlayVersion).toBe(2);
  });

  test('a malformed value in the snapshot (not a boolean) is dropped: v1', async () => {
    const h = createHarness();
    const bad = snapshot();
    (bad.flags as Record<string, unknown>)['overlay.v2'] = 'true';
    await h.connect(bad);
    expect(h.store.getView().overlayVersion).toBe(1);
  });

  test('flag_change flips it both ways at the next frame, mid ad break, without a restart', async () => {
    const h = createHarness();
    await h.connect();
    const versions: number[] = [];
    h.store.subscribe(() => versions.push(h.store.getView().overlayVersion));
    h.sendLive(flip(1, true));
    h.paint();
    expect(h.store.getView()).toMatchObject({ overlayVersion: 2, adVisible: true });
    h.sendLive(flip(2, false));
    h.paint();
    expect(h.store.getView()).toMatchObject({ overlayVersion: 1, adVisible: true });
    expect(versions).toEqual([2, 1]);
  });

  test('a reconnect snapshot carries the current value (v2 survives a resume, and a reset to off goes back to v1)', async () => {
    const h = createHarness();
    await h.connect(snapshot({ flags: { 'overlay.v2': true } }));
    expect(h.store.getView().overlayVersion).toBe(2);
    h.sendLive(msg.snapshot(snapshot({ run: 2, flags: { 'overlay.v2': false } }), true));
    h.paint();
    expect(h.store.getView().overlayVersion).toBe(1);
  });

  test('a new match whose snapshot does not mention the flag starts from the default (v1), not from the match before', async () => {
    const h = createHarness();
    await h.connect(snapshot({ flags: { 'overlay.v2': true, 'polls.enabled': false } }));
    expect(h.store.getView().overlayVersion).toBe(2);
    const next = snapshot({ run: 2, ad_break: { active: false } });
    next.flags = {};
    h.sendLive(msg.snapshot(next, true));
    h.paint();
    expect(h.store.getView().overlayVersion).toBe(1);
    // The same for the polls kill switch: off in the match before, not mentioned now, so polls show.
    h.sendLive(msg.event(event(1, 'poll_open', { poll_id: 'poll-1' })));
    h.paint();
    expect(h.store.getView().poll?.phase).toBe('open');
  });

  test('the version does not change anything else in the view', async () => {
    const off = createHarness();
    const on = createHarness();
    await off.connect();
    await on.connect(snapshot({ flags: { 'overlay.v2': true } }));
    for (const h of [off, on]) {
      h.sendLive(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
      h.paint();
    }
    const { overlayVersion: v1, ...viewOff } = off.store.getView();
    const { overlayVersion: v2, ...viewOn } = on.store.getView();
    expect([v1, v2]).toEqual([1, 2]);
    expect(viewOn).toEqual(viewOff);
  });
});
