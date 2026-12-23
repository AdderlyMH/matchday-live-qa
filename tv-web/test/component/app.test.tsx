import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { accepted } from '../helpers/fake-http';
import {
  AD_BREAK_END,
  event,
  msg,
  POLL_CLOSE,
  POLL_OPEN,
  snapshot,
  voteMsg,
} from '../helpers/fixtures';
import { settle } from '../helpers/harness';
import { renderApp } from '../helpers/render';

const user = () => userEvent.setup({ delay: null });

/** The distinct DOM states in order, without repeats. */
function distinct(frames: { ad: boolean; poll: boolean }[]) {
  return frames
    .filter((f, i) => i === 0 || f.ad !== frames[i - 1]!.ad || f.poll !== frames[i - 1]!.poll)
    .map(({ ad, poll }) => ({ ad, poll }));
}

describe('tv-web: ad break and poll (R-01)', () => {
  test('R-01: the poll stays hidden during an ad break, even once it is open', async () => {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(event(1, 'poll_open', { poll_id: 'poll-1' })));
    expect(app.byId('ad-overlay')).toBeTruthy();
    expect(app.byId('player-state').textContent).toBe('ad');
    expect(app.maybe('poll-panel')).toBeNull();
  });

  test.each([
    ['in seq order', [AD_BREAK_END, POLL_OPEN]],
    ['reversed (poll_open arrives first)', [POLL_OPEN, AD_BREAK_END]],
  ])(
    'R-01, R-04: ad_break_end and poll_open of one tick, %s, commit in ONE render: no frame with both, none with neither',
    async (_order, events) => {
      const app = renderApp();
      await app.connect();
      const before = app.frames.length;
      app.live(...events.map((e) => msg.event(e)));
      const during = app.frames.slice(before);
      expect(during.some((f) => f.ad && f.poll)).toBe(false);
      expect(distinct([app.frames[before - 1]!, ...during])).toEqual([
        { ad: true, poll: false },
        { ad: false, poll: true },
      ]);
      expect(app.frames.every((f) => !(f.ad && f.poll))).toBe(true);
      expect(app.byId('player-state').textContent).toBe('playing');
    },
  );

  test('R-01: the batch renders once (one commit for both events)', async () => {
    const app = renderApp();
    await app.connect();
    const before = app.frames.length;
    app.live(msg.event(POLL_OPEN), msg.event(AD_BREAK_END));
    expect(app.frames.length - before).toBe(1);
  });

  test.each([
    ['v1', false],
    ['v2', true],
  ])(
    'R-01, R-11: the results of a closed poll leave the screen when an ad break starts, and come back after it (overlay %s)',
    async (_version, v2) => {
      const app = renderApp();
      await app.connect(snapshot({ flags: { 'overlay.v2': v2 } }));
      app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN), msg.event(POLL_CLOSE));
      expect(app.focused()).toBe('poll-dismiss');

      app.live(msg.event(event(4, 'ad_break_start', {}, 31_000)));
      expect(app.maybe('ad-overlay')).not.toBeNull();
      expect(app.maybe('poll-panel')).toBeNull();
      expect(app.focused()).toBe('feed-list');

      app.live(msg.event(event(5, 'ad_break_end', {}, 61_000)));
      expect(app.maybe('ad-overlay')).toBeNull();
      expect(app.maybe('poll-results-label')?.textContent).toBe('Results');
      expect(app.focused()).toBe('poll-dismiss');
      expect(app.frames.every((f) => !(f.ad && f.poll))).toBe(true);
    },
  );

  test('R-04: a re-delivered poll_open does not add a second panel', async () => {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN), msg.event(POLL_OPEN));
    app.live(msg.event(POLL_OPEN));
    expect(app.container.querySelectorAll('[data-testid="poll-panel"]')).toHaveLength(1);
  });
});

describe('tv-web: poll focus and voting (R-03, R-11)', () => {
  async function openPoll() {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    return app;
  }

  test("R-11: an option button's accessible name contains its visible text (WCAG 2.5.3, found by AXE-001)", async () => {
    const app = await openPoll();
    const button = app.byId('poll-option--option-b');
    const visible = Array.from(button.querySelectorAll('*'))
      .filter((el) => !el.closest('.visually-hidden') && el.children.length === 0)
      .map((el) => el.textContent ?? '')
      .filter((text) => text.trim() !== '')
      .join(' ');
    expect(visible).toBe('Ironvale Foxes 0');
    expect(screen.getByRole('button', { name: /Ironvale Foxes 0 votes/ })).toBe(button);
  });

  test('R-11: the first option gets real DOM focus when the poll appears', async () => {
    const app = await openPoll();
    expect(document.activeElement).toBe(app.byId('poll-option--option-a'));
  });

  test('R-03, R-11: D-pad down then Enter sends exactly one vote; "Vote sent" then "Voted"', async () => {
    const app = await openPoll();
    const keys = user();
    await keys.keyboard('{ArrowDown}');
    expect(app.focused()).toBe('poll-option--option-b');
    await keys.keyboard('{Enter}');
    expect(app.byId('poll-vote-status').textContent).toBe('Vote sent');
    await keys.keyboard('{Enter}');
    expect(app.harness.http.votePosts()).toHaveLength(1);
    expect(app.harness.http.votePosts()[0]?.body).toEqual({
      member_id: 'member-a',
      option_id: 'option-b',
    });
    await app.step(async () => {
      app.harness.http.lastVote().respond(201, accepted('poll-1', 'option-b'));
      await settle();
    });
    expect(app.byId('poll-vote-status').textContent).toBe('Voted');
    expect(app.byId('poll-option--option-b').getAttribute('aria-pressed')).toBe('true');
  });

  test('a pointer click on an option votes too', async () => {
    const app = await openPoll();
    await user().click(app.byId('poll-option--option-c'));
    expect(app.harness.http.votePosts()[0]?.body).toMatchObject({ option_id: 'option-c' });
  });

  test('live tally counts show next to each option', async () => {
    const app = await openPoll();
    await app.step(() =>
      app.harness.voteSocket().send(voteMsg.tally('poll-1', { 'option-b': 4 }, 4)),
    );
    expect(app.byId('poll-count--option-b').textContent).toBe('4');
    expect(app.byId('poll-count--option-a').textContent).toBe('0');
  });

  test('R-05: the countdown shows the time left by the server clock', async () => {
    const app = await openPoll();
    expect(app.byId('poll-countdown').textContent).toBe('0:30');
    await app.step(async () => {
      app.harness.http.state.time = { virtual_ms: 12_000, running: false, mode: 'manual' };
      app.harness.scheduler.advance(1000);
      await settle();
    });
    expect(app.byId('poll-countdown').textContent).toBe('0:18');
  });

  test('R-06, R-11: the kill switch hides the panel and focus moves to feed-list', async () => {
    const app = await openPoll();
    app.live(msg.event(event(3, 'flag_change', { name: 'polls.enabled', enabled: false })));
    expect(app.maybe('poll-panel')).toBeNull();
    expect(document.activeElement).toBe(app.byId('feed-list'));
  });

  test('R-11: after close the panel shows results and focus lands on poll-dismiss; dismiss focuses feed-list', async () => {
    const app = await openPoll();
    app.live(msg.event(POLL_CLOSE));
    expect(app.byId('poll-results-label').textContent).toBe('Results');
    expect(app.byId('poll-option--option-a').tagName).not.toBe('BUTTON');
    expect(document.activeElement).toBe(app.byId('poll-dismiss'));
    await user().keyboard('{Enter}');
    expect(app.maybe('poll-panel')).toBeNull();
    expect(document.activeElement).toBe(app.byId('feed-list'));
  });

  test('R-11: Escape and Backspace are Back: the default is prevented and focus goes to feed-list', async () => {
    const app = await openPoll();
    const escape = fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(escape).toBe(false); // preventDefault was called
    expect(document.activeElement).toBe(app.byId('feed-list'));
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Backspace' })).toBe(false);
    expect(fireEvent.keyDown(document.activeElement!, { key: 'a' })).toBe(true);
  });

  test('R-11: left and right move between the poll and the feed', async () => {
    const app = await openPoll();
    await user().keyboard('{ArrowRight}');
    expect(app.focused()).toBe('feed-list');
    await user().keyboard('{ArrowLeft}');
    expect(app.focused()).toBe('poll-option--option-a');
  });
});

describe('tv-web: score, feed, banner, announcer', () => {
  test('R-02: the connection banner goes in the same commit that paints the first snapshot, never before', async () => {
    const app = renderApp();
    const h = app.harness;
    await app.step(async () => {
      h.store.start();
      await h.live.whenCount(1);
    });
    await app.step(() => h.vote.last().send(voteMsg.tallySnapshot()));
    // The live snapshot message has arrived but is not painted yet: the banner stays.
    await app.step(() => h.live.last().send(msg.snapshot()));
    expect(app.byId('connection-banner').textContent).toBe('Reconnecting...');
    expect(app.byId('match-period').textContent).toBe('Waiting for the match');
    // The next frame paints the snapshot and drops the banner, in one commit.
    await app.step(() => h.paint());
    expect(app.maybe('connection-banner')).toBeNull();
    expect(app.byId('match-period').textContent).toBe('Half time');
    expect(app.frames.filter((f) => !f.banner && f.period === 'Waiting for the match')).toEqual([]);
  });

  test('R-03: a socket that drops before its snapshot is painted never reports connected', async () => {
    const app = renderApp();
    const h = app.harness;
    await app.step(async () => {
      h.store.start();
      await h.live.whenCount(1);
    });
    await app.step(() => {
      h.vote.last().send(voteMsg.tallySnapshot());
      h.live.last().send(msg.snapshot());
      h.live.last().drop(1006);
    });
    await app.step(() => h.paint());
    expect(app.byId('connection-banner').textContent).toBe('Reconnecting...');
    expect(app.frames.every((f) => f.banner)).toBe(true);
  });

  test('score bar, clock, period and feed items keyed by event id', async () => {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(AD_BREAK_END), msg.event(event(2, 'goal', { team: 'home' }, 10)));
    expect(app.byId('score-home').textContent).toBe('2');
    expect(app.byId('score-away').textContent).toBe('0');
    expect(app.byId('match-clock').textContent).toBe('45:00');
    expect(app.byId('match-period').textContent).toBe('Half time');
    expect(app.byId('feed-item--evt-0002').textContent).toBe('Goal: Lumen Bay Lanterns. 2–0');
    expect(app.byId('feed-item--evt-0001').textContent).toBe('Back to the match');
    expect(app.byId('score-bar')).toBeTruthy();
    expect(app.byId('player-surface')).toBeTruthy();
    expect(app.byId('app-root')).toBeTruthy();
  });

  test('R-03: the connection banner reads "Reconnecting..." while a socket is down, and clears', async () => {
    const app = renderApp();
    expect(app.byId('connection-banner').textContent).toBe('Reconnecting...');
    await app.connect();
    expect(app.maybe('connection-banner')).toBeNull();
    await app.step(() => app.harness.liveSocket().drop(1006));
    expect(app.byId('connection-banner').textContent).toBe('Reconnecting...');
    await app.step(async () => {
      app.harness.scheduler.advance(250);
      await app.harness.live.whenCount(2);
      app.harness.sendLive(msg.resumed(0));
    });
    expect(app.maybe('connection-banner')).toBeNull();
  });

  test('the announcer is a polite live region that announces goals and the poll opening', async () => {
    const app = renderApp();
    await app.connect(snapshot({ ad_break: { active: false, started_at_ms: null } }));
    const announcer = app.byId('announcer');
    expect(announcer.getAttribute('aria-live')).toBe('polite');
    expect(announcer.textContent).toBe('');
    app.live(msg.event(event(1, 'goal', { team: 'home', scorer: 'A. Brightwater' })));
    expect(announcer.textContent).toBe(
      'Goal for Lumen Bay Lanterns, A. Brightwater. Lumen Bay Lanterns 2, Ironvale Foxes 0.',
    );
    app.live(msg.event(event(2, 'poll_open', { poll_id: 'poll-1' })));
    expect(announcer.textContent).toBe('Poll open: Who will score next?');
  });

  test('unmounting stops listening to keys', async () => {
    const app = renderApp();
    await app.connect();
    app.unmount();
    act(() => {
      expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true);
    });
  });
});
