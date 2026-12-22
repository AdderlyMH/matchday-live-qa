import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { loadAlerts, loadLabels, loadQuarantine, loadRules } from '../../src/config';
import { buildDashboard } from '../../src/dashboard';
import { demoHistory } from '../../src/demo';
import { renderSite, TOKENS } from '../../src/site/render';
import { esc, lineChart, strip } from '../../src/site/svg';
import { ciRecordSchema, chaosRecordSchema } from '../../src/types';
import { ci, job, JOB, test as tc } from '../support/build';

const root = join(__dirname, '..', '..');
const files = {
  rules: loadRules(join(root, 'classification.yaml')),
  labels: loadLabels(join(root, 'labels.yaml')),
  alerts: loadAlerts(join(root, 'alerts.yaml')),
  quarantine: loadQuarantine(join(root, '..', 'test-plan', 'quarantine.yaml')),
};
const now = new Date('2026-12-21T12:00:00Z');

export function demoPage(): string {
  const dashboard = buildDashboard({
    history: demoHistory(now),
    ...files,
    now,
    dataNote: 'DEMO DATA',
  });
  return renderSite(dashboard, { repoUrl: 'https://github.com/example/repo' });
}

describe('the demo history', () => {
  test('every generated record is a valid record, the same every time', () => {
    const history = demoHistory(now);
    for (const r of history.ci) ciRecordSchema.parse(r);
    for (const r of history.chaos) chaosRecordSchema.parse(r);
    expect(history.ci.length).toBeGreaterThan(150);
    expect(history.chaos).toHaveLength(45);
    expect(JSON.stringify(demoHistory(now))).toBe(JSON.stringify(history));
  });

  test('it shows every part of the page: flakes, each label, debt, a firing alert, a mutation run', () => {
    const d = buildDashboard({ history: demoHistory(now), ...files, now, dataNote: null });
    expect(d.flakes.length).toBeGreaterThan(0);
    expect(d.failureCounts.environment).toBeGreaterThan(0);
    expect(d.failureCounts.infra).toBeGreaterThan(0);
    expect(d.summary.debt).toBeGreaterThan(0);
    expect(d.alerts.find((a) => a.name === 'chaos-nightly')?.status).toBe('firing');
    expect(d.mutations[0]).toMatchObject({ mutation: 'f', caught: true });
    expect(d.passRates.length).toBe(11 * 3 + 1); // eleven scenarios on three platforms, AXE-001 on tv-web
    expect(d.trend.length).toBe(45);
  });
});

describe('the page', () => {
  const html = demoPage();

  test('every section, and the demo banner', () => {
    for (const heading of [
      'Summary',
      'Alerts',
      'Flaky tests and jobs',
      'Failure classification',
      'Durations',
      'Scenarios by platform',
      'Flake trend',
      'Parity, mutations and chaos',
      'Quarantine',
    ]) {
      expect(html).toContain(`>${heading}</h2>`);
    }
    expect(html).toContain('DEMO DATA');
    expect(html).toContain('lang="en"');
  });

  test('self-contained: no script, no external resource, no inline style attribute; the one style block allowed by its hash', () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\ssrc=/i);
    expect(html).not.toMatch(/<link/i);
    expect(html).not.toMatch(/\sstyle="/i);
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
    const hash = createHash('sha256').update(style).digest('base64');
    expect(html).toContain(`style-src 'sha256-${hash}'`);
    expect(html).toContain("default-src 'none'");
  });

  test('every CSS variable the style uses is defined, in light and in dark', () => {
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
    const used = new Set([...style.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]));
    const [light, dark] = style.split('@media (prefers-color-scheme: dark)');
    for (const block of [light!, dark!]) {
      const defined = new Set([...block.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]));
      expect([...used].filter((v) => !defined.has(v))).toEqual([]);
    }
    expect(used.size).toBeGreaterThan(10);
  });

  test('every chart has a summary label and a data table', () => {
    const charts = html.match(/<svg class="chart"[^>]*>/g) ?? [];
    expect(charts).toHaveLength(3);
    for (const c of charts) expect(c).toMatch(/role="img" aria-label="[^"]{40,}"/);
    expect(html.match(/<summary>Data table: /g)).toHaveLength(3);
  });

  test('a hostile test name or message is text, never markup', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const history = {
      ci: [
        ci({
          tests: [
            tc('tv-web', `VOTE-001: ${evil}`, {
              result: 'failed',
              message: `"><script>alert(2)</script>`,
            }),
          ],
          jobs: [job(JOB.web, { conclusion: 'failure' })],
        }),
      ],
      chaos: [],
      rollups: [],
      problems: [],
    };
    const page = renderSite(buildDashboard({ history, ...files, now, dataNote: null }), {
      repoUrl: null,
    });
    expect(page).not.toContain('<img');
    expect(page).not.toContain('<script');
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('an empty history renders, with "none" and "no data" instead of numbers', () => {
    const page = renderSite(
      buildDashboard({
        history: { ci: [], chaos: [], rollups: [], problems: ['records/ci/x.json: bad'] },
        ...files,
        now,
        dataNote: null,
      }),
      { repoUrl: null },
    );
    expect(page).toContain('No data yet for this chart.');
    expect(page).toContain('No scenario results on main yet.');
    expect(page).toContain('1 history file(s) could not be read');
    expect(page).not.toContain('href="https://');
  });
});

describe('svg', () => {
  test('esc', () => {
    expect(esc(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });

  test('a line chart with one point, and the strip of passes and failures', () => {
    const chart = lineChart({
      id: 'c',
      label: 'One',
      series: [{ name: 'a', color: 's1', points: [{ x: '2026-12-01', y: 5 }] }],
      format: String,
    });
    expect(chart).toContain('Latest: a 5 on 2026-12-01');
    expect(chart.match(/<circle/g)).toHaveLength(1);
    const s = strip([true, false, true]);
    expect(s.match(/class="pass"/g)).toHaveLength(2);
    expect(s.match(/class="cross"/g)).toHaveLength(1);
    expect(s).toContain('aria-hidden="true"');
  });

  test('two lines ending at the same value: their end labels do not overlap', () => {
    const chart = lineChart({
      id: 'c',
      label: 'Same end',
      series: [
        { name: 'p50', color: 's1', points: [{ x: '2026-12-01', y: 10 }] },
        { name: 'p95', color: 's2', points: [{ x: '2026-12-01', y: 10 }] },
      ],
      format: String,
    });
    const ys = [...chart.matchAll(/<text class="direct" x="[\d.]+" y="([\d.]+)">/g)].map((m) =>
      Number(m[1]),
    );
    expect(ys).toHaveLength(2);
    expect(Math.abs(ys[0]! - ys[1]!)).toBeGreaterThanOrEqual(13);
  });

  test('a series with no values says so', () => {
    const chart = lineChart({
      id: 'c',
      label: 'Two',
      series: [
        { name: 'a', color: 's1', points: [{ x: '2026-12-01', y: 1 }] },
        { name: 'b', color: 's2', points: [{ x: '2026-12-01', y: null }] },
      ],
      format: String,
    });
    expect(chart).toContain('b no data');
  });
});

/** WCAG 2.x relative luminance and contrast ratio. */
function contrast(a: string, b: string): number {
  const lum = (hex: string): number => {
    const [r, g, bl] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('contrast (WCAG AA) of the colour tokens, light and dark', () => {
  test.each(['light', 'dark'] as const)('%s: text 4.5:1, chart marks and focus 3:1', (mode) => {
    const t = TOKENS[mode];
    const text: [string, string, string][] = [
      ['ink on page', t.ink, t.page],
      ['ink on surface', t.ink, t.surface],
      ['muted on surface', t.muted, t.surface],
      ['muted on page', t.muted, t.page],
      ['link on surface', t.link, t.surface],
      ['link on page', t.link, t.page],
      ['pass', t.passInk, t.passBg],
      ['fail', t.failInk, t.failBg],
      ['warn', t.warnInk, t.warnBg],
      ['warn note on page', t.warnInk, t.warnBg],
      ['info', t.infoInk, t.infoBg],
    ];
    for (const [what, fg, bg] of text)
      expect([what, contrast(fg, bg) >= 4.5]).toEqual([what, true]);
    const marks: [string, string, string][] = [
      ['series 1', t.series1, t.surface],
      ['series 2', t.series2, t.surface],
      ['strip pass', t.stripPass, t.surface],
      ['strip fail', t.stripFail, t.surface],
      ['focus ring', t.focus, t.surface],
      ['focus ring on page', t.focus, t.page],
    ];
    for (const [what, fg, bg] of marks) expect([what, contrast(fg, bg) >= 3]).toEqual([what, true]);
  });
});
