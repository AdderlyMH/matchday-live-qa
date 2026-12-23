/** What a person reads: reports/bug-tests/<run>/report.md. Text of the model is shown as text, never as Markdown. */
import type { BugReport, BugResult } from './evaluate';
import { beyond, isCaught, judgeBar, scoreBugs } from './evaluate';
import type { Verdict } from './judge';
import { FIXED_RUNS } from './judge';

/** One line, with every character that means something in Markdown or HTML escaped. */
const plain = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_{}[\]()#+!|<>@~]/g, (c) => `&#${c.charCodeAt(0)};`);

const table = (head: string[], rows: string[][]): string[] => [
  `| ${head.join(' | ')} |`,
  `|${head.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${r.join(' | ')} |`),
];

const fileName = (v: Verdict): string => v.file.replace(/^.*\//, '');

function beyondCell(r: BugResult): string {
  const missed = r.siblings.filter((s) => !s.own).length;
  const found = beyond(r);
  if (missed === 0) return 'nothing to find: they catch every sibling fault';
  if (found.length === 0) return 'no';
  const suite = found.filter((s) => !s.suite).length;
  return `yes: ${found.length} of ${missed}${suite > 0 ? ` (${suite} missed by the whole suite)` : ''}`;
}

export function renderBug(r: BugResult): string[] {
  const lines = [
    `### ${r.id} (${r.split}, ${r.risks.join(', ')}): ${isCaught(r) ? 'caught' : '**not caught**'}`,
    '',
    `> ${plain(r.report)}`,
    '',
  ];
  if (r.rejected !== null) lines.push(`The whole answer was rejected: ${plain(r.rejected)}`, '');
  for (const v of r.verdicts) {
    lines.push(
      `- \`tests/${fileName(v)}\`: ${v.valid ? '**valid**' : 'not valid'}. ${plain(v.title)}`,
      `  - reason given: ${plain(v.reason)}`,
      `  - fixed code: passed ${v.fixed_passes} of ${FIXED_RUNS}; on the bug: ${v.caught === null ? 'not run' : v.caught ? 'failed with an assertion' : 'no failed assertion'}`,
      ...v.problems.map((p) => `  - problem: ${plain(p)}`),
      ...r.siblings.flatMap((s, i) =>
        v.siblings[i] === true
          ? [
              `  - also catches: ${plain(s.what)}${s.own ? '' : s.suite ? ' (missed by the hand-written tests of this bug)' : ' (missed by every hand-written jsdom test)'}`,
            ]
          : [],
      ),
    );
  }
  lines.push('');
  if (r.untested.length > 0)
    lines.push(
      'Where the model says the same risk may be untested. **Not checked by anything**:',
      '',
      ...r.untested.map((u) => `- ${u.platform}: ${plain(u.where)}: ${plain(u.why)}`),
      '',
    );
  if (r.scenarios.length > 0)
    lines.push(
      `To compare, from the test plan: scenarios with ${r.risks.join(' or ')}: ${r.scenarios.join('; ')}.`,
      '',
    );
  return lines;
}

export const REVIEW_NOTE =
  'For a person to review. Nothing here was added to a test suite. A valid test still needs a reader: whether it asserts the right thing, uses invented names only (CLAUDE.md, rule 1), and does not repeat a test that exists.';

export function renderBugEval(report: BugReport): string {
  const { verdict, checks } = judgeBar(report);
  const s = scoreBugs(report.results);
  const lines = [
    '# Bug-to-tests agent eval',
    '',
    `Verdict: **${verdict}**${report.complete ? '' : ' (not every bug was asked)'}. Model \`${report.model}\`, prompt \`${report.prompt_id}\`. Calls made: ${report.calls}. Estimated cost at list prices: $${report.cost_usd.toFixed(2)} (a subscription is not billed per call).`,
    ...(report.stopped ? ['', `**Stopped early**: ${plain(report.stopped)}`] : []),
    '',
    REVIEW_NOTE,
    '',
    '## Against the bar (ADR 0019)',
    '',
    ...table(
      ['check', 'value', 'bar', 'ok'],
      checks.map((c) => [c.name, c.value, c.bar, c.ok ? 'yes' : '**NO**']),
    ),
    '',
    `Answers rejected whole: ${s.rejected}.`,
    '',
    '## Per bug',
    '',
    ...table(
      ['bug', 'split', 'caught', 'valid of generated', 'catches what its hand-written tests miss'],
      report.results.map((r) => [
        r.id,
        r.split,
        isCaught(r) ? 'yes' : '**no**',
        `${r.verdicts.filter((v) => v.valid).length} of ${r.verdicts.length}`,
        beyondCell(r),
      ]),
    ),
    '',
    'The last column: sibling faults (the same kind of fault in another place, bugs.yaml) that the tests written by a person for this bug do not catch, and a valid generated test does.',
    '',
    '## Each test',
    '',
    ...report.results.flatMap(renderBug),
  ];
  return `${lines.join('\n')}\n`;
}
