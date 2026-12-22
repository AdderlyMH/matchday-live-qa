/**
 * @jest-environment jsdom
 */
import { join } from 'node:path';
import { axe, toHaveNoViolations } from 'jest-axe';
import { loadAlerts, loadLabels, loadQuarantine, loadRules } from '../../src/config';
import { buildDashboard } from '../../src/dashboard';
import { demoHistory } from '../../src/demo';
import { renderSite } from '../../src/site/render';

expect.extend(toHaveNoViolations);

/**
 * axe-core on the generated page in jsdom. jsdom has no layout, so axe
 * cannot measure colour contrast here: site.test.ts checks the tokens, and
 * test/browser/site.a11y.test.ts runs axe in real Chrome.
 */
test('the dashboard has no axe violations (jsdom)', async () => {
  const root = join(__dirname, '..', '..');
  const now = new Date('2026-12-21T12:00:00Z');
  const html = renderSite(
    buildDashboard({
      history: demoHistory(now),
      rules: loadRules(join(root, 'classification.yaml')),
      labels: loadLabels(join(root, 'labels.yaml')),
      alerts: loadAlerts(join(root, 'alerts.yaml')),
      quarantine: loadQuarantine(join(root, '..', 'test-plan', 'quarantine.yaml')),
      now,
      dataNote: 'DEMO DATA',
    }),
    { repoUrl: 'https://github.com/example/repo' },
  );
  document.documentElement.innerHTML = new DOMParser().parseFromString(
    html,
    'text/html',
  ).documentElement.innerHTML;
  document.documentElement.lang = 'en';
  const results = await axe(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(results).toHaveNoViolations();
  // Keyboard: every table region and every data-table summary can take focus.
  expect(document.querySelectorAll('.scroll[tabindex="0"]').length).toBeGreaterThan(8);
  expect(document.querySelectorAll('details > summary').length).toBe(3);
}, 30_000);
