/**
 * axe on overlay v2 in each state a member can see (R-11, R-07): the same
 * states and rules as axe.test.tsx, with overlay.v2 on. The accessible name
 * of an option contains its visible text (WCAG 2.5.3), as in v1.
 */
import { screen } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import { AD_BREAK_END, msg, POLL_CLOSE, POLL_OPEN, snapshot } from '../helpers/fixtures';
import { renderApp } from '../helpers/render';

expect.extend(toHaveNoViolations);

const V2 = { 'overlay.v2': true };

async function check(): Promise<void> {
  expect(document.querySelector('[data-overlay-version="2"]')).not.toBeNull();
  expect(await axe(document.body)).toHaveNoViolations();
}

describe('accessibility (axe) with overlay v2: zero violations', () => {
  test('R-11: ad break', async () => {
    const app = renderApp();
    await app.connect(snapshot({ flags: V2 }));
    expect(app.byId('ad-overlay')).toBeTruthy();
    await check();
  });

  test('R-11: poll open, and option names contain their visible text (WCAG 2.5.3)', async () => {
    const app = renderApp();
    await app.connect(snapshot({ flags: V2 }));
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    expect(screen.getByRole('button', { name: /Ironvale Foxes 0 votes/ })).toBe(
      app.byId('poll-option--option-b'),
    );
    expect(screen.getByRole('group', { name: 'Who will score next?' })).toBe(
      app.byId('poll-panel'),
    );
    await check();
  });

  test('R-11: poll results', async () => {
    const app = renderApp();
    await app.connect(snapshot({ flags: V2 }));
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN), msg.event(POLL_CLOSE));
    expect(screen.getByRole('button', { name: 'Close poll results' })).toBe(
      app.byId('poll-dismiss'),
    );
    await check();
  });

  test('R-11: reconnecting', async () => {
    const app = renderApp();
    await app.connect(snapshot({ flags: V2 }));
    await app.step(() => app.harness.liveSocket().drop(1006));
    expect(screen.getByRole('status')).toBe(app.byId('connection-banner'));
    await check();
  });
});
