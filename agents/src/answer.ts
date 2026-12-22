/** Reads and checks the model's answer. Nothing unchecked leaves this file. */
import { LABELS } from '@matchday/metrics';
import { z } from 'zod';
import type { InputFailure, TriageInput } from './input';

export const ANSWER_LABELS = [...LABELS, 'unsure'] as const;
export type AnswerLabel = (typeof ANSWER_LABELS)[number];

/** Shorter quotes ("is", "failed") are in every log and prove nothing. */
export const MIN_QUOTE = 8;

const verdictSchema = z
  .object({
    failure: z.string(),
    label: z.enum(ANSWER_LABELS),
    evidence: z.array(z.string().min(1).max(600)).max(5),
    next_step: z.string().min(1).max(600),
  })
  .strict();
const answerSchema = z.object({ answers: z.array(verdictSchema) }).strict();
type Verdict = z.infer<typeof verdictSchema>;

/** The same schema for Claude Code's --json-schema (without the dialect line, which its validator does not need). */
export const ANSWER_JSON_SCHEMA = JSON.stringify({
  ...z.toJSONSchema(answerSchema),
  $schema: undefined,
});
/** Names how the answer is asked for, in every report. */
export const ANSWER_FORMAT = 'json-schema';

/**
 * One checked answer. Never called `label` and never with a `who`: it is the
 * agent's suggestion, and labels.yaml refuses it as an entry.
 */
export type Suggestion =
  | {
      failure: string;
      status: 'suggested';
      suggested_label: AnswerLabel;
      evidence: string[];
      next_step: string;
      by: string;
    }
  | { failure: string; status: 'rejected'; reasons: string[]; by: string };

const strings = (f: InputFailure): string[] =>
  [f.test, f.job, f.failed_step, ...f.lines].filter((s): s is string => s !== null);

function quoteProblems(verdict: Verdict, failure: InputFailure, input: TriageInput): string[] {
  const own = strings(failure);
  const all = [
    ...input.failures.flatMap(strings),
    ...input.jobs.flatMap((j) => [j.name, j.failed_step ?? '', ...j.lines]),
  ];
  const problems: string[] = [];
  for (const quote of verdict.evidence) {
    if (quote.trim().length < MIN_QUOTE) problems.push(`quote too short: ${JSON.stringify(quote)}`);
    else if (!all.some((s) => s.includes(quote)))
      problems.push(`quote not in the input: ${JSON.stringify(quote)}`);
  }
  if (verdict.label !== 'unsure') {
    if (verdict.evidence.length === 0) problems.push('no evidence quoted');
    else if (problems.length === 0 && !verdict.evidence.some((q) => own.some((s) => s.includes(q))))
      problems.push('no quote is from the failure itself');
  }
  return problems;
}

function parse(text: string): { answers: Verdict[] } | { problem: string } {
  const body = /^\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*$/.exec(text)?.[1] ?? text;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { problem: 'the answer is not JSON' };
  }
  const result = answerSchema.safeParse(json);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  return {
    problem: `the answer does not fit the schema: ${issue?.path.join('.') ?? ''}: ${issue?.message ?? ''}`,
  };
}

export function checkAnswer(text: string, input: TriageInput, by: string): Suggestion[] {
  const rejectAll = (reason: string): Suggestion[] =>
    input.failures.map((f) => ({ failure: f.id, status: 'rejected', reasons: [reason], by }));
  const parsed = parse(text);
  if ('problem' in parsed) return rejectAll(parsed.problem);
  const asked = input.failures.map((f) => f.id);
  const answered = parsed.answers.map((a) => a.failure);
  if ([...answered].sort().join() !== [...asked].sort().join())
    return rejectAll(`answers for [${answered.join(', ')}], asked for [${asked.join(', ')}]`);
  return input.failures.map((failure) => {
    const verdict = parsed.answers.find((a) => a.failure === failure.id)!;
    const reasons = quoteProblems(verdict, failure, input);
    if (reasons.length > 0) return { failure: failure.id, status: 'rejected', reasons, by };
    return {
      failure: failure.id,
      status: 'suggested',
      suggested_label: verdict.label,
      evidence: verdict.evidence,
      next_step: verdict.next_step,
      by,
    };
  });
}
