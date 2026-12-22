import type { CiRecord } from '@matchday/metrics';
import type { Suggestion } from './answer';
import { checkAnswer } from './answer';
import type { TriageInput } from './input';
import { triageInput } from './input';
import type { TriageModel } from './model';
import { buildPrompt, PROMPT_ID } from './prompt';

export interface TriageResult {
  model: string;
  prompt_id: string;
  /** 0 when there was nothing to triage, else 1: a rejected answer is never asked for again. */
  calls: 0 | 1;
  input: TriageInput;
  suggestions: Suggestion[];
  /** The model's text as it came, for the report. */
  raw: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
}

/** One failed run attempt in, one checked suggestion per failure out. Writes nothing. */
export async function triage(record: CiRecord, model: TriageModel): Promise<TriageResult> {
  const { input } = triageInput(record);
  const base = { model: model.name, prompt_id: PROMPT_ID, input };
  if (input.failures.length === 0)
    return { ...base, calls: 0, suggestions: [], raw: null, cost_usd: null, duration_ms: null };
  const reply = await model.ask(buildPrompt(input));
  return {
    ...base,
    calls: 1,
    suggestions: checkAnswer(reply.text, input, `triage-agent (${model.name})`),
    raw: reply.text,
    cost_usd: reply.cost_usd,
    duration_ms: reply.duration_ms,
  };
}
