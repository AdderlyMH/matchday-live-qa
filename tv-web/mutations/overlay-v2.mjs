// Mutation runs for the overlay rewrite (phase 7, R-07, docs/adr/0015): each
// mutation plants one regression in overlay v2, then runs every check that
// should catch it and reverts the file (always, in `finally`).
//
//   npm run compose:up                       # the e2e suite needs the stack
//   node tv-web/mutations/overlay-v2.mjs     # all six, from the repo root
//   node tv-web/mutations/overlay-v2.mjs c   # one, by id
//
// Checks per mutation: tv-web's unit, component and a11y tests (jsdom), the
// e2e suite with both overlay versions (npm run e2e: invariants I1-I4 and
// scenario assertions), and the parity comparer on the traces it wrote
// (npm run parity). Results: reports/mutations/overlay-v2.json and .md.
// A mutation is caught when at least one check fails because of it.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const V2 = 'tv-web/src/components/overlay/v2';
const OUT = path.join(ROOT, 'reports', 'mutations');
/** Colour codes in Jest's failure messages. */
const ANSI = new RegExp(`${String.fromCharCode(27)}[[][0-9;]*m`, 'g');

/** Each: one exact replacement (the text must occur once). */
export const MUTATIONS = [
  {
    id: 'a',
    what: 'v2 shows the poll panel while the ad overlay is visible (an exit transition holds the ad cover for one render as the poll card comes in)',
    file: `${V2}/LayeredOverlay.tsx`,
    find: `  const activate = useStableCallback(onActivate);
  return (
    <div className="overlay-layer">
      {connectionDown && <ConnectionNotice />}
      {layer.kind === 'ad' && <AdCover />}`,
    replace: `  const activate = useStableCallback(onActivate);
  const wasAd = useRef(false);
  const holdAd = wasAd.current && layer.kind === 'poll';
  useEffect(() => {
    wasAd.current = layer.kind === 'ad';
  });
  return (
    <div className="overlay-layer">
      {connectionDown && <ConnectionNotice />}
      {(layer.kind === 'ad' || holdAd) && <AdCover />}`,
    extra: [
      {
        find: `import type { OverlayProps } from '../types';`,
        replace: `import { useEffect, useRef } from 'react';\nimport type { OverlayProps } from '../types';`,
      },
    ],
  },
  {
    id: 'b',
    what: 'v2 changes the focus order: the ad cover takes focus when it appears (and the focused element disappears when the ad ends)',
    file: `${V2}/AdCover.tsx`,
    find: `    <section className="ad-overlay" data-testid="ad-overlay" aria-label={COPY.adRegionLabel}>`,
    replace: `    <section
      className="ad-overlay"
      data-testid="ad-overlay"
      aria-label={COPY.adRegionLabel}
      tabIndex={-1}
      ref={(el) => el?.focus()}
    >`,
  },
  {
    id: 'b2',
    what: 'v2 changes the focus order: the first option has no focus target, so focus does not follow the poll when the ad ends (it stays behind on feed-list while D-pad focus says option-a)',
    file: `${V2}/PollChoice.tsx`,
    find: `      data-focus-id={row.focusId}`,
    replace: `      data-focus-id={row.optionId === 'option-a' ? undefined : row.focusId}`,
  },
  {
    id: 'c',
    what: 'v2 sends a different vote request: an option votes when it gets focus (select on focus), so the first option is voted for when the poll opens',
    file: `${V2}/PollChoice.tsx`,
    find: `      onClick={() => onActivate(row.focusId)}`,
    replace: `      onClick={() => onActivate(row.focusId)}
      onFocus={() => onActivate(row.focusId)}`,
  },
  {
    id: 'd',
    what: 'v2 forgets the "ad" player-state text (its table maps the ad state to "playing")',
    file: `${V2}/copy.ts`,
    find: `  ad: 'ad',`,
    replace: `  ad: 'playing',`,
  },
  {
    id: 'e',
    what: 'the overlay selection caches the flag: once v2 has been drawn it stays, so the kill switch is ignored mid-show',
    file: 'tv-web/src/components/overlay/PlayerOverlay.tsx',
    find: `export function PlayerOverlay({ version, ...props }: OverlayProps & { version: OverlayVersion }) {
  return version === 2 ? <LayeredOverlay {...props} /> : <ClassicOverlay {...props} />;`,
    replace: `export function PlayerOverlay({ version, ...props }: OverlayProps & { version: OverlayVersion }) {
  const latched = useRef(false);
  if (version === 2) latched.current = true;
  return latched.current ? <LayeredOverlay {...props} /> : <ClassicOverlay {...props} />;`,
    extra: [
      {
        find: `import type { OverlayVersion } from '../../app/flags';`,
        replace: `import { useRef } from 'react';\nimport type { OverlayVersion } from '../../app/flags';`,
      },
    ],
  },
  {
    id: 'f',
    what: 'v2 renames a text (the ad cover line reads "The match resumes after the break.")',
    file: `${V2}/copy.ts`,
    find: `  adText: 'The match continues after the break.',`,
    replace: `  adText: 'The match resumes after the break.',`,
  },
];

function replaceOnce(text, find, replace, file) {
  const at = text.indexOf(find);
  if (at < 0 || text.indexOf(find, at + 1) >= 0)
    throw new Error(`${file}: the mutation's text must occur exactly once`);
  return text.slice(0, at) + replace + text.slice(at + find.length);
}

function run(command, args, cwd = ROOT) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: result.status ?? 1, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function failedTests(jsonFile) {
  try {
    const report = JSON.parse(readFileSync(jsonFile, 'utf8'));
    return report.testResults.flatMap((suite) =>
      suite.assertionResults
        .filter((a) => a.status === 'failed')
        .map((a) => ({
          name: a.fullName,
          reason: (a.failureMessages[0] ?? '')
            .replace(ANSI, '')
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l !== '')
            .slice(0, 2)
            .join(' / ')
            .slice(0, 300),
        })),
    );
  } catch {
    return [{ name: '(no report)', reason: `cannot read ${jsonFile}` }];
  }
}

function runChecks(id) {
  mkdirSync(OUT, { recursive: true });
  const unitJson = path.join(OUT, `overlay-v2-${id}-unit.json`);
  const e2eJson = path.join(OUT, `overlay-v2-${id}-e2e.json`);
  const unit = run(
    'npx',
    ['jest', '-c', 'jest.config.cjs', '--json', `--outputFile=${unitJson}`],
    path.join(ROOT, 'tv-web'),
  );
  // What npm run e2e does, with Jest called directly so its JSON report is written.
  run('npm', ['run', 'build', '--workspace', '@matchday/net-switch', '--silent']);
  const build = run('npm', ['run', 'build', '--workspace', '@matchday/tv-web', '--silent']);
  const e2e =
    build.code !== 0
      ? build
      : spawnSync(
          process.execPath,
          [
            '--experimental-vm-modules',
            'e2e/jest.cjs',
            '-c',
            'jest.e2e.config.cjs',
            '--json',
            `--outputFile=${e2eJson}`,
          ],
          { cwd: path.join(ROOT, 'tv-web'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
        );
  e2e.code ??= e2e.status ?? 1;
  const parity = run('node', ['test-plan/parity/dist/cli.js']);
  const parityLines = parity.out
    .split('\n')
    .filter((l) => /DIFFERS|STALE|not compared|step \d+ \(|trace:/.test(l))
    .map((l) => l.trim());
  return {
    unit: { failed: unit.code !== 0, tests: unit.code === 0 ? [] : failedTests(unitJson) },
    e2e: { failed: e2e.code !== 0, tests: e2e.code === 0 ? [] : failedTests(e2eJson) },
    parity: { failed: parity.code !== 0, lines: parityLines },
  };
}

function markdown(results) {
  const yes = (r) => (r.failed ? '**fails**' : 'passes');
  const lines = [
    '| id | mutation | component tests (jsdom) | e2e (I1-I4, assertions) | parity comparer | caught |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of results) {
    const caught = r.unit.failed || r.e2e.failed || r.parity.failed;
    lines.push(
      `| ${r.id} | ${r.what} | ${yes(r.unit)} (${r.unit.tests.length}) | ${yes(r.e2e)} (${r.e2e.tests.length}) | ${yes(r.parity)} | ${caught ? 'yes' : '**NO**'} |`,
    );
  }
  for (const r of results) {
    lines.push('', `### ${r.id}: ${r.what}`, '');
    for (const t of r.unit.tests) lines.push(`- component: ${t.name}: ${t.reason}`);
    for (const t of r.e2e.tests) lines.push(`- e2e: ${t.name}: ${t.reason}`);
    for (const l of r.parity.lines.slice(0, 12)) lines.push(`- parity: \`${l}\``);
  }
  return `${lines.join('\n')}\n`;
}

const only = process.argv[2];
// `baseline` runs the same checks with nothing changed: every column must say "passes",
// which proves a "fails" in a mutation row comes from the mutation, not from the runner.
const BASELINE = { id: 'baseline', what: 'no mutation (control run)', file: null };
const selected =
  only === 'baseline' ? [BASELINE] : MUTATIONS.filter((m) => only === undefined || m.id === only);
if (selected.length === 0) throw new Error(`no mutation ${only}`);
execFileSync('npm', ['run', 'build', '--workspace', '@matchday/parity', '--silent'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
const results = [];
for (const m of selected) {
  const files = new Map();
  try {
    const edits = m.file === null ? [] : [{ find: m.find, replace: m.replace }, ...(m.extra ?? [])];
    for (const edit of edits) {
      const file = path.join(ROOT, m.file);
      const before = files.get(file) ?? readFileSync(file, 'utf8');
      if (!files.has(file)) files.set(file, before);
      const current = readFileSync(file, 'utf8');
      writeFileSync(file, replaceOnce(current, edit.find, edit.replace, m.file));
    }
    process.stdout.write(`mutation ${m.id}: ${m.what}\n`);
    const checks = runChecks(m.id);
    results.push({ id: m.id, what: m.what, ...checks });
    const caught = checks.unit.failed || checks.e2e.failed || checks.parity.failed;
    process.stdout.write(
      `  component ${checks.unit.failed ? 'FAIL' : 'pass'}, e2e ${checks.e2e.failed ? 'FAIL' : 'pass'}, parity ${checks.parity.failed ? 'FAIL' : 'pass'}: ${caught ? 'caught' : 'NOT CAUGHT'}\n`,
    );
  } finally {
    for (const [file, text] of files) writeFileSync(file, text);
  }
}
writeFileSync(path.join(OUT, 'overlay-v2.json'), `${JSON.stringify(results, null, 2)}\n`);
writeFileSync(path.join(OUT, 'overlay-v2.md'), markdown(results));
process.stdout.write(`results: ${path.join(OUT, 'overlay-v2.md')}\n`);
const caughtAll = results
  .filter((r) => r.id !== 'baseline')
  .every((r) => r.unit.failed || r.e2e.failed || r.parity.failed);
const baselineClean = results
  .filter((r) => r.id === 'baseline')
  .every((r) => !r.unit.failed && !r.e2e.failed && !r.parity.failed);
process.exitCode = caughtAll && baselineClean ? 0 : 1;
