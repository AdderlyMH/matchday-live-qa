/**
 * The dashboard page: one self-contained HTML file (no script, no external
 * resource, no tracking). Its only inline style is allowed by hash in the
 * page's Content-Security-Policy. Accessibility (the project's R-11 rules):
 * landmarks and headings, every table keyboard-reachable, status as icon +
 * word + colour, every chart with a summary label and a data table, AA
 * contrast in light and dark (test/unit/site.test.ts checks the tokens).
 */
import { createHash } from 'node:crypto';
import type { Dashboard } from '../dashboard';
import { FLAKE_WINDOW, PASS_WINDOW } from '../dashboard';
import type { Label, Platform } from '../types';
import { PLATFORMS } from '../types';
import { esc, lineChart, strip } from './svg';

export interface SiteOptions {
  /** https://github.com/<owner>/<repo>, for links to runs and docs; null: no links. */
  repoUrl: string | null;
}

/** Colour tokens; the contrast test reads this object. */
export const TOKENS = {
  light: {
    page: '#f9f9f9',
    surface: '#ffffff',
    ink: '#191919',
    muted: '#595959',
    grid: '#e7e7e7',
    link: '#1757ac',
    focus: '#1757ac',
    series1: '#257de0',
    series2: '#c4501a',
    passBg: '#e3f5e6',
    passInk: '#00590d',
    failBg: '#fde8e8',
    failInk: '#a61b1c',
    warnBg: '#fff3d6',
    warnInk: '#6b4a00',
    infoBg: '#eceff3',
    infoInk: '#333b45',
    stripPass: '#4d7d55',
    stripFail: '#dc3c3d',
  },
  dark: {
    page: '#0b0b0b',
    surface: '#191919',
    ink: '#efefef',
    muted: '#b0b0b0',
    grid: '#303030',
    link: '#84b9f3',
    focus: '#84b9f3',
    series1: '#338ced',
    series2: '#e76624',
    passBg: '#16331b',
    passInk: '#8fe39b',
    failBg: '#3d1616',
    failInk: '#ffb3b3',
    warnBg: '#3a2e0a',
    warnInk: '#ffd77a',
    infoBg: '#262b31',
    infoInk: '#d6dde6',
    stripPass: '#5fae6b',
    stripFail: '#eb6263',
  },
} as const;

const vars = (t: Record<string, string>): string =>
  Object.entries(t)
    .map(([k, v]) => `--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${v}`)
    .join(';');

const STYLE = `
:root{color-scheme:light dark;${vars(TOKENS.light)}}
@media (prefers-color-scheme: dark){:root{${vars(TOKENS.dark)}}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--link)}
a:focus-visible,summary:focus-visible,.scroll:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.skip{position:absolute;left:-999px;top:0;background:var(--surface);padding:.5rem 1rem}
.skip:focus{left:1rem}
header,main,footer{max-width:1200px;margin:0 auto;padding:1rem 1.5rem}
h1{font-size:1.6rem;margin:.5rem 0}
h2{font-size:1.25rem;margin:2rem 0 .5rem;padding-top:.5rem;border-top:1px solid var(--grid)}
h3{font-size:1.05rem;margin:1.25rem 0 .5rem}
.muted{color:var(--muted)}
.note{background:var(--warn-bg);color:var(--warn-ink);padding:.5rem .75rem;border-radius:6px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:.75rem;margin:1rem 0;padding:0}
.tile{background:var(--surface);border:1px solid var(--grid);border-radius:8px;padding:.75rem 1rem;margin:0}
.tile dt{color:var(--muted);font-size:.9rem}
.tile dd{margin:.25rem 0 0;font-size:1.6rem;font-weight:600}
.tile dd small{display:block;font-size:.85rem;font-weight:400;color:var(--muted)}
.scroll{overflow-x:auto;background:var(--surface);border:1px solid var(--grid);border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:.92rem}
caption{text-align:left;padding:.5rem .75rem;color:var(--muted)}
th,td{text-align:left;padding:.4rem .75rem;border-top:1px solid var(--grid);vertical-align:top}
th{font-weight:600}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.msg{max-width:42rem;overflow-wrap:anywhere;font-family:ui-monospace,Consolas,monospace;font-size:.85rem}
.status{display:inline-block;padding:0 .5rem;border-radius:999px;font-weight:600;white-space:nowrap}
.status.pass{background:var(--pass-bg);color:var(--pass-ink)}
.status.fail{background:var(--fail-bg);color:var(--fail-ink)}
.status.warn{background:var(--warn-bg);color:var(--warn-ink)}
.status.info{background:var(--info-bg);color:var(--info-ink)}
figure{margin:1rem 0;background:var(--surface);border:1px solid var(--grid);border-radius:8px;padding:.75rem}
figcaption{font-weight:600;margin-bottom:.25rem}
.chart{width:100%;max-width:760px;height:auto}
.chart .grid{stroke:var(--grid);stroke-width:1}
.chart .axis{stroke:var(--muted);stroke-width:1}
.chart .tick,.chart .direct{fill:var(--muted);font-size:11px}
.chart .direct{fill:var(--ink)}
.chart circle{stroke:var(--surface);stroke-width:2}
.chart circle.s1{fill:var(--series1)}
.chart circle.s2{fill:var(--series2)}
.chart path.s1{stroke:var(--series1)}
.chart path.s2{stroke:var(--series2)}
.swatch.s1{background:var(--series1)}
.swatch.s2{background:var(--series2)}
.chart circle:hover{r:6}
.legend{display:flex;gap:1rem;margin:0 0 .25rem;padding:0;list-style:none;color:var(--muted);font-size:.9rem}
.swatch{display:inline-block;width:.8rem;height:.8rem;border-radius:2px;margin-right:.35rem;vertical-align:middle}
.strip .pass{fill:var(--strip-pass)}
.strip .fail{fill:var(--strip-fail)}
.strip .cross{stroke:#fff;stroke-width:1.5}
details{margin:.5rem 0}
summary{cursor:pointer;color:var(--link)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
`;

const STYLE_HASH = `sha256-${createHash('sha256').update(STYLE).digest('base64')}`;

const pct = (x: number | null): string =>
  x === null ? 'n/a' : `${(Math.round(x * 1000) / 10).toFixed(1)} %`;
const minutes = (s: number | null): string =>
  s === null ? 'n/a' : s >= 120 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`;
const day = (iso: string | null): string => (iso === null ? 'n/a' : iso.slice(0, 10));

type Tone = 'pass' | 'fail' | 'warn' | 'info';
const ICON: Record<Tone, string> = { pass: '✓', fail: '✗', warn: '!', info: '•' };
const status = (tone: Tone, text: string): string =>
  `<span class="status ${tone}"><span aria-hidden="true">${ICON[tone]} </span>${esc(text)}</span>`;

const LABEL_TONE: Record<Label | 'unlabelled', Tone> = {
  product: 'fail',
  test: 'warn',
  environment: 'info',
  infra: 'info',
  unlabelled: 'warn',
};

function table(
  id: string,
  caption: string,
  head: string[],
  rows: string[][],
  numeric: number[] = [],
): string {
  if (rows.length === 0) return `<p class="muted" id="${id}">${esc(caption)}: none.</p>`;
  const th = head
    .map((h, i) => `<th scope="col"${numeric.includes(i) ? ' class="num"' : ''}>${esc(h)}</th>`)
    .join('');
  const body = rows
    .map(
      (r) =>
        `<tr>${r.map((c, i) => `<td${numeric.includes(i) ? ' class="num"' : ''}>${c}</td>`).join('')}</tr>`,
    )
    .join('');
  // A scrollable region is focusable so a keyboard can scroll it (WCAG 2.1.1).
  return `<div class="scroll" role="region" aria-labelledby="${id}-caption" tabindex="0"><table id="${id}"><caption id="${id}-caption">${esc(caption)}</caption><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function runLink(repoUrl: string | null, runId: number, attempt?: number): string {
  const text = attempt === undefined ? `run ${runId}` : `run ${runId} #${attempt}`;
  return repoUrl
    ? `<a href="${esc(`${repoUrl}/actions/runs/${runId}${attempt ? `/attempts/${attempt}` : ''}`)}">${esc(text)}</a>`
    : esc(text);
}

function chartFigure(
  id: string,
  title: string,
  chart: string,
  legend: { name: string; color: 's1' | 's2' }[],
  tableHtml: string,
): string {
  const legendHtml =
    legend.length > 1
      ? `<ul class="legend">${legend.map((l) => `<li><span class="swatch ${l.color}"></span>${esc(l.name)}</li>`).join('')}</ul>`
      : '';
  return `<figure aria-labelledby="${id}-title"><figcaption id="${id}-title">${esc(title)}</figcaption>${legendHtml}${chart}<details><summary>Data table: ${esc(title)}</summary>${tableHtml}</details></figure>`;
}

export function renderSite(d: Dashboard, options: SiteOptions): string {
  const s = d.summary;
  const repo = options.repoUrl;
  const docs = (path: string, text: string): string =>
    repo ? `<a href="${esc(`${repo}/blob/main/${path}`)}">${esc(text)}</a>` : esc(text);

  const tiles = [
    [
      'Main pass rate',
      pct(s.mainPassRate.rate),
      `${s.mainPassRate.green} of the last ${s.mainPassRate.runs} main runs green on the first attempt`,
    ],
    [
      'Flake rate',
      pct(s.flake.rate),
      `${s.flake.flaky} flaky of ${s.flake.results} results (last ${FLAKE_WINDOW} runs of each test and job)`,
    ],
    [
      'Unlabelled failures',
      String(s.debt),
      s.oldestDebtDays === null
        ? 'reliability debt: none'
        : `reliability debt; oldest ${s.oldestDebtDays} days`,
    ],
    ['CI time p95 (main)', minutes(s.ciWallP95), 'first job start to last job end, last 30 days'],
    [
      'Last chaos run',
      s.chaos.verdict === null ? 'none' : s.chaos.verdict === 'pass' ? 'pass' : 'fail',
      s.chaos.at === null
        ? 'no chaos record yet'
        : `${day(s.chaos.at)}${s.chaos.failedExperiments.length ? `; not passing: ${s.chaos.failedExperiments.join(', ')}` : ''}`,
    ],
  ]
    .map(
      ([title, value, note]) =>
        `<div class="tile"><dt>${esc(title!)}</dt><dd>${esc(value!)}<small>${esc(note!)}</small></dd></div>`,
    )
    .join('');

  const alertRows = d.alerts.map((a) => [
    esc(a.name),
    a.status === 'firing'
      ? status('fail', 'firing')
      : a.status === 'ok'
        ? status('pass', 'ok')
        : status('info', 'not enough data'),
    a.value === null ? 'n/a' : esc(String(Math.round(a.value * 1000) / 1000)),
    esc(`${a.op} ${a.threshold}`),
    esc('runs' in a.window ? `last ${a.window.runs} runs` : `last ${a.window.days} days`),
    esc(String(a.samples)),
    `<span class="msg">${esc(a.details.slice(0, 3).join(' · ') || a.description)}</span>`,
  ]);

  const flakeRows = d.flakes.map((f) => [
    esc(f.kind === 'job' ? 'job' : (f.platform ?? '')),
    esc(f.name),
    esc(f.scenario ?? '—'),
    `${f.flaky} / ${f.runs}`,
    pct(f.rate),
    `<span class="msg">${f.groups.map((g) => `${g.count}× ${esc(g.signature)}`).join('<br>') || '—'}</span>`,
  ]);

  const counts = d.failureCounts;
  const countRows = [
    ...(['product', 'test', 'environment', 'infra', 'unlabelled'] as const).map((k) => [
      status(LABEL_TONE[k], k),
      String(counts[k]),
    ]),
    [status('info', 'knock-on (not a failure of its own)'), String(d.knockOn)],
  ];
  const failureRows = d.failures
    .slice(0, 60)
    .map((f) => [
      esc(day(f.created_at)),
      runLink(repo, f.run_id, f.attempt),
      esc(f.branch ?? ''),
      esc(
        f.kind === 'test'
          ? `${f.platform} ${f.test}`
          : `job: ${f.job}${f.step ? ` (step: ${f.step})` : ''}`,
      ),
      `<span class="msg">${esc(f.message || '(no message)')}</span>`,
      f.suspected
        ? `${esc(f.suspected.label)} <span class="muted">(${esc(f.suspected.rule)})</span>`
        : '—',
      f.human
        ? `${esc(f.human.label)} <span class="muted">(${esc(f.human.who)}; ${esc(f.human.ref)})</span>`
        : '—',
      f.knock_on
        ? status(
            'info',
            f.knock_on
              .map((k) => `knock-on of ${k.job.split(' (')[0]}: ${k.conclusion}`)
              .join(', '),
          )
        : f.label
          ? status(LABEL_TONE[f.label], f.label)
          : status('warn', f.debt ? 'unlabelled (debt)' : 'unlabelled'),
      f.flaky ? 'yes' : 'no',
    ]);

  const trend = d.trend;
  const wallChart = lineChart({
    id: 'chart-ci-wall',
    label: 'CI time on main per day, p50 and p95',
    series: [
      { name: 'p50', color: 's1', points: trend.map((r) => ({ x: r.date, y: r.ci_wall.p50 })) },
      { name: 'p95', color: 's2', points: trend.map((r) => ({ x: r.date, y: r.ci_wall.p95 })) },
    ],
    format: minutes,
  });
  const wallTable = table(
    'table-ci-wall',
    'CI time on main per day',
    ['day', 'attempts', 'p50', 'p95'],
    trend
      .filter((r) => r.ci_wall.n > 0)
      .map((r) => [
        esc(r.date),
        String(r.ci_wall.n),
        minutes(r.ci_wall.p50),
        minutes(r.ci_wall.p95),
      ]),
    [1, 2, 3],
  );
  const flakeChart = lineChart({
    id: 'chart-flake',
    label: 'Flaky results per day, as a share of all test and job results',
    series: [
      {
        name: 'flaky share',
        color: 's1',
        points: trend.map((r) => ({ x: r.date, y: r.results ? r.flaky / r.results : null })),
      },
    ],
    format: pct,
  });
  const flakeTable = table(
    'table-flake-trend',
    'Flaky results per day',
    ['day', 'results', 'flaky', 'share'],
    trend
      .filter((r) => r.results > 0)
      .map((r) => [esc(r.date), String(r.results), String(r.flaky), pct(r.flaky / r.results)]),
    [1, 2, 3],
  );

  const jobRows = d.durations.jobs.map((j) => [
    esc(j.name),
    String(j.recent.n),
    minutes(j.recent.p50),
    minutes(j.recent.p95),
    minutes(j.previous.p95),
    j.growth === null ? 'n/a' : `${j.growth >= 0 ? '+' : ''}${Math.round(j.growth * 100)} %`,
  ]);
  const suiteRows = d.durations.suites.map((sv) => [
    esc(sv.platform),
    String(sv.recent.n),
    minutes(sv.recent.p50),
    minutes(sv.recent.p95),
  ]);
  const ttgRows = d.ttg.prs
    .slice(0, 30)
    .map((t) => [
      esc(`#${t.pr}`),
      esc(day(t.first_run_at)),
      t.green_at === null ? status('warn', 'not green yet') : esc(`${t.hours} h`),
      String(t.attempts),
    ]);

  const scenarios = [...new Set(d.passRates.map((p) => p.scenario))].sort();
  const matrixRows = scenarios.map((sc) => [
    `<th scope="row">${esc(sc)}</th>`,
    ...PLATFORMS.map((p: Platform) => {
      const cell = d.passRates.find((x) => x.scenario === sc && x.platform === p);
      if (!cell) return '<span class="muted">no runs</span>';
      const tone: Tone = cell.rate === 1 ? 'pass' : cell.rate >= 0.9 ? 'warn' : 'fail';
      const words = `${cell.passed} of ${cell.runs} passed; oldest to newest: ${cell.history.map((ok) => (ok ? 'pass' : 'fail')).join(', ')}`;
      return `${status(tone, pct(cell.rate))} ${strip(cell.history)}<span class="sr">${esc(words)}</span>`;
    }),
  ]);
  const matrixHead = ['scenario', ...PLATFORMS]
    .map((h) => `<th scope="col">${esc(h)}</th>`)
    .join('');
  const matrix =
    matrixRows.length === 0
      ? '<p class="muted" id="table-matrix">No scenario results on main yet.</p>'
      : `<div class="scroll" role="region" aria-labelledby="table-matrix-caption" tabindex="0"><table id="table-matrix"><caption id="table-matrix-caption">Pass rate per scenario and platform on main, last ${PASS_WINDOW} runs; each square is one run, oldest first (filled: passed, crossed: failed)</caption><thead><tr>${matrixHead}</tr></thead><tbody>${matrixRows
          .map(
            (r) =>
              `<tr>${r[0]}${r
                .slice(1)
                .map((c) => `<td>${c}</td>`)
                .join('')}</tr>`,
          )
          .join('')}</tbody></table></div>`;

  const conclusionTone = (c: string | null): Tone =>
    c === 'success' ? 'pass' : c === 'failure' ? 'fail' : 'info';
  const parity = d.parity
    ? table(
        'table-parity',
        `Migration parity on the newest main run with parity (${day(d.parity.created_at)}, run ${d.parity.run_id})`,
        ['where', 'result'],
        [
          ...PLATFORMS.map((p) => [
            esc(`${p} (its e2e job's parity step)`),
            status(conclusionTone(d.parity!.platforms[p]), d.parity!.platforms[p] ?? 'no result'),
          ]),
          [
            'parity job (all three platforms)',
            status(conclusionTone(d.parity.job), d.parity.job ?? 'no result'),
          ],
        ],
      )
    : '<p class="muted">No parity result on main yet.</p>';
  const mutationTable = table(
    'table-mutations',
    'iOS mutation runs (a planted bug: the run must fail)',
    ['day', 'run', 'mutation', 'iOS UI tests', 'verdict'],
    d.mutations
      .slice(0, 20)
      .map((m) => [
        esc(day(m.created_at)),
        runLink(repo, m.run_id),
        esc(m.mutation),
        esc(m.conclusion ?? 'n/a'),
        m.caught ? status('pass', 'caught') : status('fail', 'not caught'),
      ]),
  );

  const latest = d.chaos.latest;
  const chaosTable = latest
    ? table(
        'table-chaos',
        `Latest chaos run: ${day(latest.created_at)}, ${latest.event}, run ${latest.run_id}${latest.experiments.length === 0 ? ' (no experiment results recorded)' : ''}`,
        ['experiment', 'result', 'iterations passed', 'key numbers', 'failures'],
        latest.experiments.map((e) => [
          esc(e.id),
          status(
            e.verdict === 'pass' ? 'pass' : e.verdict === 'flaky' ? 'warn' : 'fail',
            e.verdict,
          ),
          `${e.passed} / ${e.iterations}`,
          `<span class="msg">${esc(
            Object.entries(e.numbers)
              .slice(0, 6)
              .map(([k, v]) => `${k}=${v}`)
              .join('; '),
          )}</span>`,
          `<span class="msg">${esc(e.failures.join(' · ') || '—')}</span>`,
        ]),
        [2],
      )
    : '<p class="muted">No chaos run recorded yet.</p>';
  const ch003Chart = lineChart({
    id: 'chart-ch003',
    label: "CH-003's p95 vote attempt time per chaos run",
    series: [
      {
        name: 'CH-003 p95',
        color: 's1',
        points: d.chaos.ch003.map((c) => ({ x: c.at.slice(0, 10), y: c.p95_ms })),
      },
    ],
    format: (v) => `${Math.round(v)} ms`,
  });
  const ch003Table = table(
    'table-ch003',
    "CH-003's p95 per chaos run",
    ['run time', 'p95'],
    d.chaos.ch003.map((c) => [esc(c.at.slice(0, 16).replace('T', ' ')), `${c.p95_ms} ms`]),
    [1],
  );

  const quarantineTable = table(
    'table-quarantine',
    'Entries of test-plan/quarantine.yaml',
    ['scenario', 'platform', 'owner', 'expires', 'days left', 'issue'],
    d.quarantine.entries.map((e) => [
      esc(e.scenario),
      esc(e.platform),
      esc(e.owner),
      esc(e.expires),
      e.expired ? status('fail', `expired ${-e.days_left} days ago`) : String(e.days_left),
      `<a href="${esc(e.issue)}">${esc(e.issue)}</a>`,
    ]),
  );
  const notQuarantined = table(
    'table-not-quarantined',
    `Tests that flaked in their last ${FLAKE_WINDOW} runs and are not quarantined`,
    ['platform', 'test', 'scenario', 'flaky runs', 'last flaky'],
    d.quarantine.flakyNotQuarantined.map((f) => [
      esc(f.platform ?? ''),
      esc(f.name),
      esc(f.scenario ?? 'none (cannot be quarantined)'),
      `${f.flaky} / ${f.runs}`,
      esc(day(f.last_flaky_at)),
    ]),
  );

  const problems = d.data.problems.length
    ? `<details><summary>${d.data.problems.length} history file(s) could not be read</summary><ul>${d.data.problems.map((p) => `<li class="msg">${esc(p)}</li>`).join('')}</ul></details>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src '${STYLE_HASH}'; img-src 'self' data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>Matchday Live: test system health</title>
<style>${STYLE}</style>
</head>
<body>
<a class="skip" href="#main">Skip to the metrics</a>
<header>
<h1>Matchday Live: test system health</h1>
<p class="muted">Generated ${esc(d.generated_at.slice(0, 16).replace('T', ' '))} UTC from ${d.data.ci_records} CI and ${d.data.chaos_records} chaos run attempts (${esc(day(d.data.first))} to ${esc(day(d.data.last))}; ${d.data.backfilled} rebuilt from the API, without JUnit where the artifact had expired). How every number is computed: ${docs('docs/metrics.md', 'docs/metrics.md')}.</p>
${d.data.note ? `<p class="note">${esc(d.data.note)}</p>` : ''}
${problems}
</header>
<main id="main">
<section aria-labelledby="h-summary"><h2 id="h-summary">Summary</h2><dl class="tiles">${tiles}</dl></section>
<section aria-labelledby="h-alerts"><h2 id="h-alerts">Alerts</h2>
<p>Rules in ${docs('metrics/alerts.yaml', 'metrics/alerts.yaml')}; a firing alert has a GitHub issue labelled <code>quality-alert</code>.</p>
${table('table-alerts', 'Alert rules and their current value', ['alert', 'status', 'value', 'fires when', 'window', 'samples', 'why'], alertRows, [2, 5])}
</section>
<section aria-labelledby="h-flaky"><h2 id="h-flaky">Flaky tests and jobs</h2>
<p>Flaky: failed in one attempt and passed in another attempt of the same run, or failed in a run while it passed in another run on the same commit.</p>
${table('table-flaky', `Worst offenders over the last ${FLAKE_WINDOW} runs of each, with their failure messages grouped`, ['platform', 'name', 'scenario', 'flaky runs', 'flake rate', 'failure messages'], flakeRows, [3, 4])}
</section>
<section aria-labelledby="h-failures"><h2 id="h-failures">Failure classification</h2>
<p>Suspected labels come from ${docs('metrics/classification.yaml', 'metrics/classification.yaml')} and are never <em>product</em>; human labels from ${docs('metrics/labels.yaml', 'metrics/labels.yaml')} win. Unlabelled failures on main, and flaky ones anywhere, are reliability debt. plan-check or parity failing on the missing report of a job that failed or was cancelled is a <em>knock-on</em>: shown, never counted as a failure or debt.</p>
${table('table-failure-counts', 'Failures of the last 30 days by label (human, else suspected)', ['label', 'failures'], countRows, [1])}
${table('table-failures', 'Newest failures (60 at most)', ['day', 'run', 'branch', 'test or job', 'message', 'suspected', 'human', 'label', 'flaky'], failureRows)}
</section>
<section aria-labelledby="h-durations"><h2 id="h-durations">Durations</h2>
${chartFigure(
  'fig-ci-wall',
  'CI time on main per day (p50 and p95)',
  wallChart,
  [
    { name: 'p50', color: 's1' },
    { name: 'p95', color: 's2' },
  ],
  wallTable,
)}
${table('table-jobs', 'Job durations: last 30 days against the 30 days before', ['job', 'runs', 'p50', 'p95', 'p95 before', 'change'], jobRows, [1, 2, 3, 4, 5])}
${table('table-suites', 'End-to-end suite time per platform (sum of the test times), last 30 days', ['platform', 'runs', 'p50', 'p95'], suiteRows, [1, 2, 3])}
<h3>Time to green per pull request</h3>
<p>Median ${d.ttg.medianHours === null ? 'n/a' : `${d.ttg.medianHours} h`} from the first CI run to the end of the first green attempt, median ${d.ttg.medianAttempts ?? 'n/a'} attempts (pull requests of the last 30 days).</p>
${table('table-ttg', 'Pull requests, newest first', ['pull request', 'first run', 'time to first green', 'attempts'], ttgRows, [3])}
</section>
<section aria-labelledby="h-matrix"><h2 id="h-matrix">Scenarios by platform</h2>${matrix}</section>
<section aria-labelledby="h-flake-trend"><h2 id="h-flake-trend">Flake trend</h2>${chartFigure('fig-flake', 'Flaky share of results per day', flakeChart, [], flakeTable)}</section>
<section aria-labelledby="h-parity"><h2 id="h-parity">Parity, mutations and chaos</h2>
${parity}
${mutationTable}
${chaosTable}
${chartFigure('fig-ch003', "CH-003's p95 per chaos run (the tracked chaos number)", ch003Chart, [], ch003Table)}
</section>
<section aria-labelledby="h-quarantine"><h2 id="h-quarantine">Quarantine</h2>
${quarantineTable}
${notQuarantined}
</section>
</main>
<footer><p class="muted">No tracking, no external resources. Only test names, job names and failure messages (with secrets removed) are stored: ${docs('docs/adr/0016-quality-metrics.md', 'ADR 0016')}.</p></footer>
</body>
</html>
`;
}
