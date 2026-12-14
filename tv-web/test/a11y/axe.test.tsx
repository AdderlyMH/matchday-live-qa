import { axe, toHaveNoViolations } from 'jest-axe';
import { AD_BREAK_END, msg, POLL_CLOSE, POLL_OPEN, snapshot } from '../helpers/fixtures';
import { renderApp } from '../helpers/render';

expect.extend(toHaveNoViolations);

/**
 * axe on the page body in each state a member can see (R-11). jsdom has
 * no layout, so axe cannot measure colour contrast here: contrast is checked
 * on the design tokens in styles.test.ts, and in a real browser in phase 2B.
 * lang and title live in index.html and are checked there too.
 */
async function check(): Promise<void> {
  // document.body, not documentElement: jest-axe checks an element in place only
  // if body contains it; anything else is copied into body.innerHTML, which
  // tests a copy and leaves a stray app behind for the next test.
  expect(await axe(document.body)).toHaveNoViolations();
  expect(document.querySelectorAll('[data-testid="app-root"]')).toHaveLength(1);
}

describe('accessibility (axe): zero violations', () => {
  test('R-11: pre-match', async () => {
    const app = renderApp();
    await app.connect(
      snapshot({
        match: { period: 'pre_match', match_clock_ms: 0, score: { home: 0, away: 0 } },
        ad_break: { active: false, started_at_ms: null },
      }),
    );
    expect(app.byId('match-period').textContent).toBe('Pre-match');
    await check();
  });

  test('R-11: ad break', async () => {
    const app = renderApp();
    await app.connect();
    expect(app.byId('ad-overlay')).toBeTruthy();
    await check();
  });

  test('R-11: poll open', async () => {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN));
    expect(app.byId('poll-panel')).toBeTruthy();
    await check();
  });

  test('R-11: poll results', async () => {
    const app = renderApp();
    await app.connect();
    app.live(msg.event(AD_BREAK_END), msg.event(POLL_OPEN), msg.event(POLL_CLOSE));
    expect(app.byId('poll-results-label')).toBeTruthy();
    await check();
  });

  test('R-11: reconnecting', async () => {
    const app = renderApp();
    await app.connect();
    await app.step(() => app.harness.liveSocket().drop(1006));
    expect(app.byId('connection-banner')).toBeTruthy();
    await check();
  });
});

describe('the axe check itself', () => {
  test('it fails on a known violation (a button with no name), so a pass means something', async () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const results = await axe(document.body);
    button.remove();
    expect(results.violations.map((v) => v.id)).toContain('button-name');
  });
});
