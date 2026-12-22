/**
 * The generated dashboard in real Chrome: axe-core with every rule on
 * (colour contrast included, which jsdom cannot measure), in light and dark
 * colour schemes, and keyboard focus. `npm run test:a11y --workspace
 * @matchday/metrics`; metrics.yml runs it before deploying the page.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AxePuppeteer } from '@axe-core/puppeteer';
import type { Browser, Page } from 'puppeteer';
import puppeteer from 'puppeteer';
import { loadAlerts, loadLabels, loadQuarantine, loadRules } from '../../src/config';
import { buildDashboard } from '../../src/dashboard';
import { demoHistory } from '../../src/demo';
import { renderSite } from '../../src/site/render';

const root = join(__dirname, '..', '..');
const now = new Date('2026-12-21T12:00:00Z');
let browser: Browser;
let dir: string;
let url: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'metrics-site-'));
  // METRICS_SITE_HTML: check a generated page (metrics.yml checks the one it deploys); else the demo page.
  const given = process.env.METRICS_SITE_HTML;
  const html = given
    ? readFileSync(given, 'utf8')
    : renderSite(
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
  writeFileSync(join(dir, 'index.html'), html);
  url = pathToFileURL(join(dir, 'index.html')).href;
  // CI=true on GitHub's Ubuntu runners: the sandbox needs user namespaces they restrict (as tv-web's e2e harness).
  browser = await puppeteer.launch({ args: process.env.CI ? ['--no-sandbox'] : [] });
});

afterAll(async () => {
  await browser?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function open(scheme: 'light' | 'dark'): Promise<Page> {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  const blocked: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Refused/.test(m.text())) blocked.push(m.text());
  });
  await page.goto(url, { waitUntil: 'load' });
  expect(blocked).toEqual([]);
  return page;
}

test.each(['light', 'dark'] as const)(
  'axe in Chrome, %s colour scheme: no violations (contrast included)',
  async (scheme) => {
    const page = await open(scheme);
    const results = await new AxePuppeteer(page)
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    expect(
      results.violations.map(
        (v) =>
          `${v.id}: ${v.nodes
            .map((n) => n.target.join(' '))
            .slice(0, 3)
            .join(', ')}`,
      ),
    ).toEqual([]);
    // The style block is allowed by its hash: the page is styled.
    expect(await page.$eval('body', (b) => getComputedStyle(b).fontFamily)).toMatch(
      /system-ui|Segoe|sans/,
    );
    await page.close();
  },
);

test('keyboard: the skip link comes first; every table region, data-table summary and link takes focus with a visible ring', async () => {
  const page = await open('light');
  const seen: { tag: string; text: string; outline: string }[] = [];
  // Tab through the whole page, until focus leaves the document.
  for (let i = 0; i < 1000; i++) {
    await page.keyboard.press('Tab');
    if (
      await page.evaluate(
        () => document.activeElement === document.body || document.activeElement === null,
      )
    )
      break;
    seen.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        return {
          tag: el.tagName.toLowerCase(),
          text: (el.getAttribute('aria-labelledby') ?? el.textContent ?? '').slice(0, 40),
          outline: getComputedStyle(el).outlineStyle,
        };
      }),
    );
  }
  expect(seen[0]).toMatchObject({ tag: 'a', text: 'Skip to the metrics' });
  expect(seen.some((s) => s.tag === 'div' && s.text.startsWith('table-alerts'))).toBe(true);
  expect(seen.filter((s) => s.tag === 'summary')).toHaveLength(3);
  expect(seen.filter((s) => s.tag === 'div').length).toBeGreaterThan(8);
  for (const s of seen) expect([s.tag, s.text, s.outline]).toEqual([s.tag, s.text, 'solid']);
  await page.close();
});
