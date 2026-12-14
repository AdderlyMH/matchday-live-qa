/**
 * test-plan/scenarios/AXE-001.yaml: no accessibility violations (colour
 * contrast included) in pre-match, ad break, poll open, results and
 * reconnecting, with axe in a real browser at 1920x1080.
 */
import type { Page } from 'puppeteer';
import { formatAxeViolations, runAxe } from '../harness/axe';
import { isVisible, textOf, waitForGone, waitForTestId, waitForText } from '../harness/dom';
import { e2eTest } from '../harness/session';

async function expectNoAxeViolations(page: Page, state: string): Promise<void> {
  const violations = await runAxe(page);
  if (violations.length > 0) throw new Error(formatAxeViolations(state, violations));
}

e2eTest(
  'AXE-001: No accessibility violations in pre-match, ad break, poll open, results and reconnecting',
  async (t) => {
    // t-1000ms launch: the state live-sim serves right after the load (pre-match).
    const s = await t.startSession({ scenario: 'full-match-demo' });
    const { page, stack, net } = s;
    expect(await textOf(page, 'match-period')).toBe('Pre-match');
    await expectNoAxeViolations(page, 'pre-match');

    // t+2700000ms ad_break_start
    await s.advanceTo(2_700_000);
    await waitForTestId(page, 'ad-overlay');
    expect(await isVisible(page, 'ad-overlay')).toBe(true);
    await expectNoAxeViolations(page, 'ad break');

    // t+2760000ms ad_break_end and poll_open (same tick)
    await s.advanceTo(2_760_000);
    await waitForGone(page, 'ad-overlay');
    await waitForTestId(page, 'poll-panel');
    await waitForTestId(page, 'poll-option--option-a');
    await expectNoAxeViolations(page, 'poll open');

    // t+2790000ms poll_close
    await s.advanceTo(2_790_000);
    await waitForText(page, 'poll-results-label', 'Results');
    await expectNoAxeViolations(page, 'poll results');

    // t+2800000ms disconnect: network down, live-sim drops its sockets.
    await s.advanceTo(2_800_000);
    await net.down();
    await stack.injectDisconnect();
    await waitForTestId(page, 'connection-banner');
    await expectNoAxeViolations(page, 'reconnecting');

    // t+2810000ms reconnect
    await s.advanceTo(2_810_000);
    await net.up();
    await waitForGone(page, 'connection-banner');
  },
);
