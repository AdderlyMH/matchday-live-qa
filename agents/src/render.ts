/**
 * The job summary. Log text and model text are both untrusted: they appear
 * only inside code fences longer than any run of backticks in them, so they
 * cannot make a link, an image, a mention or a heading.
 */
import type { CiRecord } from '@matchday/metrics';
import type { TriageResult } from './triage';

function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

export function renderSummary(record: CiRecord, result: TriageResult): string {
  const out = [`## Triage of run ${record.run_id}, attempt ${record.attempt}`, ''];
  if (result.input.failures.length === 0) {
    out.push(
      'No failure to triage: no job or test failed in this attempt, or only as a knock-on of another job (docs/metrics.md). The model was not called.',
    );
    return `${out.join('\n')}\n`;
  }
  out.push(
    '**Suggestions of an AI agent, not a human label.** A person checks each one and writes the label in `metrics/labels.yaml` or in the pull request (CLAUDE.md, rule 13). How often the agent is right: agents/README.md.',
    '',
    `Model \`${result.model}\`, prompt \`${result.prompt_id}\`, ${result.calls} call.`,
  );
  for (const s of result.suggestions) {
    const f = result.input.failures.find((x) => x.id === s.failure)!;
    const where = [
      `job:  ${f.job}`,
      `step: ${f.failed_step ?? '-'}`,
      ...(f.test === null ? [] : [`test: ${f.test}`]),
    ];
    out.push('');
    if (s.status === 'rejected') {
      out.push(
        `### ${s.failure}: answer rejected`,
        '',
        'The answer failed the checks and is not shown. The first lines of the failure:',
        '',
        fenced([...where, '', ...f.lines.slice(0, 3)].join('\n')),
        '',
        'Why it was rejected:',
        '',
        fenced(s.reasons.join('\n')),
      );
      continue;
    }
    out.push(
      `### ${s.failure}, suggested: **${s.suggested_label}**`,
      '',
      fenced(
        [
          ...where,
          '',
          'evidence (quoted from the run):',
          ...s.evidence.map((e) => `  > ${e}`),
          '',
          `next step: ${s.next_step}`,
        ].join('\n'),
      ),
    );
  }
  return `${out.join('\n')}\n`;
}
