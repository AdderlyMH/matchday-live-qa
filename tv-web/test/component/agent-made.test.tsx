/**
 * AGENT-MADE tests: proposed by the bug-to-tests agent (docs/adr/0019, run 2,
 * claude-sonnet-5-6, prompt be54955bd4a4), then reviewed and adopted. Each one
 * closes a fault that no hand-written jsdom test caught; the patch that plants
 * it is named above the test. From here on they are tests like any other.
 */
import userEvent from '@testing-library/user-event';
import { msg, POLL_1, snapshot } from '../helpers/fixtures';
import { settle } from '../helpers/harness';
import { renderApp } from '../helpers/render';

// Agent-made: early-connected-2. Fault: agents/bug-tests/patches/early-connected.sibling-1.patch.
// Changed in review: only the risk ids in the name.
test('R-02, R-03: after the match feed restarts, the connection message stays until the new score is shown', async () => {
  const app = renderApp();
  const { harness } = app;
  await app.connect();

  await app.step(async () => {
    harness.liveSocket().drop(4001);
    harness.scheduler.runDue();
    await harness.live.whenCount(2);
  });

  expect(app.maybe('connection-banner')).not.toBeNull();

  await app.step(() => {
    const socket = harness.live.last();
    socket.open();
    socket.send(msg.snapshot(snapshot({ run: 2, match: { score: { home: 3, away: 2 } } })));
  });

  expect(app.maybe('score-home')?.textContent).toBe('1');
  expect(app.maybe('connection-banner')).not.toBeNull();

  await app.step(() => {
    harness.paint();
  });

  expect(app.maybe('score-home')?.textContent).toBe('3');
  expect(app.maybe('connection-banner')).toBeNull();
});

// Agent-made: vote-on-focus-3. Fault: agents/bug-tests/patches/vote-on-focus.sibling-2.patch.
// Changed in review: no real timers in user-event (delay: null), no early return that could end the
// test without its assertions, and the whole vote is compared, not a part of its text.
test('R-03, R-07: joining while a poll is open, only a click on a team casts the vote', async () => {
  const user = userEvent.setup({ delay: null });
  const app = renderApp();
  await app.connect(
    snapshot({
      ad_break: { active: false },
      poll: {
        id: POLL_1.id,
        question: POLL_1.question,
        options: POLL_1.options,
        state: 'open',
        opened_at_ms: 0,
        closes_at_ms: 30000,
      },
      flags: { 'overlay.v2': true },
    }),
  );
  await app.step(() => settle());
  const second = app.byId('poll-option--option-b');

  await user.hover(second);
  await app.step(() => settle());
  expect(app.harness.http.votePosts()).toHaveLength(0);

  await user.click(second);
  await app.step(() => settle());
  expect(app.harness.http.votePosts().map((r) => r.body)).toEqual([
    { member_id: 'member-a', option_id: 'option-b' },
  ]);
});
