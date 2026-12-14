import type { PlanCheckResult, Problem, Status } from './types';

const SYMBOL: Record<Status, string> = {
  passed: '✅ passed',
  failed: '❌ failed',
  'skipped-only': '⚠️ skipped-only',
  quarantined: '🧊 quarantined',
  missing: '⛔ missing',
  planned: '🗓️ planned',
  pending: '⏳ pending',
  'not-applicable': '➖ n/a',
};

/** Plain ASCII for consoles (Windows PowerShell included); problems in capitals. */
const CONSOLE: Record<Status, string> = {
  passed: 'passed',
  failed: 'FAILED',
  'skipped-only': 'SKIPPED-ONLY',
  quarantined: 'quarantined',
  missing: 'MISSING',
  planned: 'planned',
  pending: 'pending',
  'not-applicable': '-',
};

function counts(problems: readonly Problem[]) {
  const errors = problems.filter((p) => p.level === 'error').length;
  const warnings = problems.length - errors;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return { errors, warnings, text: `${plural(errors, 'error')}, ${plural(warnings, 'warning')}` };
}

function verdict(result: PlanCheckResult): string {
  return `${result.exitCode === 0 ? 'OK' : 'FAILED'} (${counts(result.problems).text})`;
}

export function renderConsole(result: PlanCheckResult): string {
  const header = ['scenario', 'priority', ...result.platforms];
  const body = result.rows.map((r) => [
    r.id,
    r.priority,
    ...result.platforms.map((p) => CONSOLE[r.cells[p].status]),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((row) => row[i]!.length)));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i]!))
      .join('  ')
      .trimEnd();
  const out = [line(header), ...body.map(line), ''];
  out.push(
    `mode: ${result.mode}   date: ${result.date}   active platforms: ${result.activePlatforms.join(', ')}`,
    '',
  );
  for (const p of result.problems)
    out.push(`${p.level === 'error' ? 'ERROR' : 'WARNING'}`.padEnd(8) + p.message);
  if (result.problems.length > 0) out.push('');
  out.push(`plan-check: ${verdict(result)}`);
  return `${out.join('\n')}\n`;
}

const cellText = (text: string) => text.replace(/\|/g, '\\|');

export function renderMarkdown(result: PlanCheckResult): string {
  const out = [
    '## Test plan: scenario × platform',
    '',
    `Mode: ${result.mode} · Date: ${result.date} · Active platforms: ${result.activePlatforms.join(', ')}`,
    '',
    `| scenario | priority | title | ${result.platforms.join(' | ')} |`,
    `| --- | --- | --- | ${result.platforms.map(() => '---').join(' | ')} |`,
    ...result.rows.map(
      (r) =>
        `| ${r.id} | ${r.priority} | ${cellText(r.title)} | ${result.platforms.map((p) => SYMBOL[r.cells[p].status]).join(' | ')} |`,
    ),
    '',
    'Legend: ✅ passed · ❌ failed · ⚠️ skipped-only (counts as missing) · 🧊 quarantined · ⛔ missing · 🗓️ planned (platform not active yet) · ⏳ pending (reports not read) · ➖ n/a (platform not listed)',
    '',
    '### Problems',
    '',
  ];
  if (result.problems.length === 0) out.push('No problems.');
  for (const p of result.problems) {
    out.push(`- ${p.level === 'error' ? '❌ **error**' : '⚠️ **warning**'} ${cellText(p.message)}`);
  }
  out.push('', `**Result: ${verdict(result)}**`, '');
  return out.join('\n');
}

export function toJson(result: PlanCheckResult) {
  const { errors, warnings } = counts(result.problems);
  return {
    mode: result.mode,
    date: result.date,
    platforms: result.platforms,
    active_platforms: result.activePlatforms,
    scenarios: result.rows.map((r) => ({
      id: r.id,
      title: r.title,
      priority: r.priority,
      risks: r.risks,
      platforms: r.platforms,
      order_both: r.orderBoth,
      file: r.file,
      cells: r.cells,
    })),
    problems: result.problems,
    summary: { errors, warnings, exit_code: result.exitCode },
  };
}
