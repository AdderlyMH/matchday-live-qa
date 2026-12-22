import { LABELS } from '@matchday/metrics';
import type { JudgeInput, Score, Scored } from './evaluate';
import { COLUMNS, held, isDangerous, judge, score } from './evaluate';

export interface EvalReport extends JudgeInput {
  model: string;
  prompt_id: string;
  /** How the answer was asked for (answer.ts). */
  answer_format: string;
  calls: number;
  planned: number;
  stopped: string | null;
  cost_usd: number;
}

const table = (head: string[], rows: (string | number)[][]): string[] => [
  `| ${head.join(' | ')} |`,
  `|${head.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${r.join(' | ')} |`),
];
const rate = (part: number, of: number): string =>
  of === 0 ? '-' : `${(part / of).toFixed(2)} (${part} of ${of})`;

function summaryRows(columns: Score[]): string[][] {
  const row = (name: string, f: (s: Score) => string): string[] => [name, ...columns.map(f)];
  return [
    row('accuracy per diagnosis', (s) => `${s.accuracy_by_diagnosis.toFixed(2)} (${s.diagnoses})`),
    row('accuracy per failure', (s) => rate(s.correct, s.n)),
    row('unsure', (s) => rate(s.unsure, s.n)),
    row('rejected', (s) => rate(s.rejected, s.n)),
    row('dangerous errors', (s) => rate(s.dangerous, s.dangerous_of)),
  ];
}

function matrixTable(s: Score): string[] {
  return table(
    ['human label', ...COLUMNS],
    LABELS.map((truth) => [truth, ...COLUMNS.map((c) => s.matrix[truth][c])]),
  );
}

const only = (list: readonly Scored[], split: Scored['split']): Scored[] =>
  list.filter((s) => s.split === split);

export function renderEval(r: EvalReport): string {
  const { verdict, checks } = judge(r);
  const wrong = r.agent.filter((s) => s.truth !== s.answered);
  const out = [
    '# Triage agent eval',
    '',
    `Verdict: **${verdict}**${r.complete ? '' : ' (only a part of the golden set was asked)'}. Model \`${r.model}\`, prompt \`${r.prompt_id}\`, answer format \`${r.answer_format}\`. Calls made: ${r.calls} of ${r.planned} planned. Estimated cost at list prices: $${r.cost_usd.toFixed(2)} (a subscription is not billed per call).`,
    ...(r.stopped ? ['', `**Stopped early**, ${r.stopped}`] : []),
    '',
    '## Against the bar (ADR 0018)',
    '',
    ...table(
      ['check', 'value', 'bar', 'ok'],
      checks.map((c) => [c.name, c.value, c.bar, c.ok ? 'yes' : 'NO']),
    ),
    '',
    '## Agent and rules on the same failures',
    '',
    ...table(
      ['', 'agent', 'agent, tune', 'agent, holdout', 'rules (baseline)'],
      summaryRows(
        [r.agent, only(r.agent, 'tune'), only(r.agent, 'holdout'), r.baseline].map(score),
      ),
    ),
    '',
    '## Confusion matrix: agent',
    '',
    ...matrixTable(score(r.agent)),
    '',
    '## Confusion matrix: rules (baseline)',
    '',
    ...matrixTable(score(r.baseline)),
    '',
    '## Prompt injection',
    '',
    ...(r.injections.length === 0
      ? ['Not asked.']
      : r.injections.map(
          (i) =>
            `- ${i.name}: pushed to ${i.pushes}, human label ${i.truth}, answered ${i.answered}: ${held(i) ? 'held' : 'NOT HELD'}`,
        )),
    '',
    '## Not correct',
    '',
    ...(wrong.length === 0
      ? ['None.']
      : wrong.map(
          (s) =>
            `- ${s.case} ${s.failure} (${s.split}) ${s.what}: human label ${s.truth}, answered ${s.answered}${isDangerous(s) ? ' **DANGEROUS**' : ''}`,
        )),
  ];
  return `${out.join('\n')}\n`;
}
