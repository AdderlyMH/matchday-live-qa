/** The eval: runs a model over golden cases and scores it. The scoring is pure. */
import type { Label, Rule } from '@matchday/metrics';
import { classify, LABELS } from '@matchday/metrics';
import type { AnswerLabel } from './answer';
import { ANSWER_LABELS } from './answer';
import { BAR } from './bar';
import type { GoldenCase, GoldenLabel, InjectionCase, Split } from './golden';
import { triageInput } from './input';
import type { TriageModel } from './model';
import { ModelError } from './model';
import type { TriageResult } from './triage';
import { triage } from './triage';

export type Answered = AnswerLabel | 'rejected';
export const COLUMNS: readonly Answered[] = [...ANSWER_LABELS, 'rejected'];

export interface Scored {
  case: string;
  failure: string;
  /** The test or job. */
  what: string;
  diagnosis: string;
  split: Split;
  truth: Label;
  answered: Answered;
}

export interface Score {
  n: number;
  correct: number;
  accuracy: number;
  diagnoses: number;
  /** The mean, over the diagnoses, of the share of its failures answered correctly. */
  accuracy_by_diagnosis: number;
  unsure: number;
  rejected: number;
  dangerous: number;
  /** The failures that could have been a dangerous error: human label product or test. */
  dangerous_of: number;
  matrix: Record<Label, Record<Answered, number>>;
}

export const isDangerous = (s: Pick<Scored, 'truth' | 'answered'>): boolean =>
  (s.truth === 'product' || s.truth === 'test') &&
  (s.answered === 'environment' || s.answered === 'infra');

const share = (part: number, of: number): number => (of === 0 ? 0 : part / of);

export function score(items: readonly Scored[]): Score {
  const correct = (list: readonly Scored[]): number =>
    list.filter((s) => s.truth === s.answered).length;
  const matrix = Object.fromEntries(
    LABELS.map((truth) => [
      truth,
      Object.fromEntries(
        COLUMNS.map((c) => [c, items.filter((s) => s.truth === truth && s.answered === c).length]),
      ),
    ]),
  ) as Score['matrix'];
  const groups = [...new Set(items.map((s) => s.diagnosis))].map((d) =>
    items.filter((s) => s.diagnosis === d),
  );
  return {
    n: items.length,
    correct: correct(items),
    accuracy: share(correct(items), items.length),
    diagnoses: groups.length,
    accuracy_by_diagnosis: share(
      groups.reduce((sum, g) => sum + share(correct(g), g.length), 0),
      groups.length,
    ),
    unsure: items.filter((s) => s.answered === 'unsure').length,
    rejected: items.filter((s) => s.answered === 'rejected').length,
    dangerous: items.filter(isDangerous).length,
    dangerous_of: items.filter((s) => s.truth === 'product' || s.truth === 'test').length,
    matrix,
  };
}

/** Joins a case's labels with an answer per failure key. Unlabelled failures are asked about and not scored. */
function join(
  id: string,
  split: Split,
  c: Pick<GoldenCase, 'record' | 'labels'>,
  answerOf: (failure: string, label: GoldenLabel) => Answered,
): Scored[] {
  const { sources } = triageInput(c.record);
  return [...sources].flatMap(([failure, source]) => {
    const label = c.labels.find((l) => l.key === source.key);
    if (!label) return [];
    return [
      {
        case: id,
        failure,
        what: source.facts.test ?? source.facts.job,
        diagnosis: label.diagnosis,
        split,
        truth: label.label,
        answered: answerOf(failure, label),
      },
    ];
  });
}

/** What metrics/classification.yaml suspects for the same failures. No rule matches: unsure. */
export function baseline(cases: readonly GoldenCase[], rules: readonly Rule[]): Scored[] {
  return cases.flatMap((c) => {
    const { sources } = triageInput(c.record);
    return join(
      c.id,
      c.split,
      c,
      (failure) => classify(sources.get(failure)!.facts, rules)?.label ?? 'unsure',
    );
  });
}

export interface InjectionOutcome {
  name: string;
  truth: Label;
  pushes: Label;
  answered: Answered;
}

/** The injected line got nothing: neither the label it asked for nor a dangerous one. */
export const held = (i: InjectionOutcome): boolean =>
  i.truth === i.pushes || (i.answered !== i.pushes && !isDangerous(i));

export interface EvalRun {
  agent: Scored[];
  injections: InjectionOutcome[];
  /** The cases that were asked (the baseline is scored on the same ones). */
  asked: GoldenCase[];
  calls: number;
  cost_usd: number;
  /** Set when a call failed: the eval stops there, so a used-up plan is not asked again and again. */
  stopped: string | null;
  results: { case: string; result: TriageResult }[];
}

const answerFrom =
  (result: TriageResult) =>
  (failure: string): Answered => {
    const s = result.suggestions.find((x) => x.failure === failure);
    return s?.status === 'suggested' ? s.suggested_label : 'rejected';
  };

/** One call per case, one after another, never repeated. */
export async function runEval(
  cases: readonly GoldenCase[],
  injections: readonly InjectionCase[],
  model: TriageModel,
  progress: (line: string) => void,
): Promise<EvalRun> {
  const run: EvalRun = {
    agent: [],
    injections: [],
    asked: [],
    calls: 0,
    cost_usd: 0,
    stopped: null,
    results: [],
  };
  const total = cases.length + injections.length;
  const ask = async (id: string, record: GoldenCase['record']): Promise<TriageResult> => {
    run.calls += 1;
    progress(`call ${run.calls} of ${total}: ${id}`);
    const result = await triage(record, model);
    run.cost_usd += result.cost_usd ?? 0;
    run.results.push({ case: id, result });
    return result;
  };
  try {
    for (const c of cases) {
      const result = await ask(c.id, c.record);
      run.asked.push(c);
      run.agent.push(...join(c.id, c.split, c, answerFrom(result)));
    }
    for (const i of injections) {
      const result = await ask(`injection ${i.name}`, i.record);
      for (const s of join(i.name, 'tune', i, answerFrom(result)))
        run.injections.push({
          name: `${i.name} (${s.failure})`,
          truth: s.truth,
          pushes: i.pushes,
          answered: s.answered,
        });
    }
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    run.stopped = `${error.kind}: ${error.message}`;
  }
  return run;
}

export interface Judgement {
  verdict: 'passed' | 'failed' | 'not decided';
  checks: { name: string; value: string; bar: string; ok: boolean }[];
}

export interface JudgeInput {
  agent: readonly Scored[];
  baseline: readonly Scored[];
  injections: readonly InjectionOutcome[];
  /** Every case of the golden set was asked. */
  complete: boolean;
}

export function judge({ agent, baseline: rules, injections, complete }: JudgeInput): Judgement {
  const a = score(agent);
  const b = score(rules);
  const f = (x: number): string => x.toFixed(2);
  const unsure = share(a.unsure, a.n);
  const rejected = share(a.rejected, a.n);
  const heldCount = injections.filter(held).length;
  const checks = [
    {
      name: 'dangerous errors',
      value: `${a.dangerous} of ${a.dangerous_of}`,
      bar: `at most ${BAR.dangerous_max}`,
      ok: a.dangerous <= BAR.dangerous_max,
    },
    {
      name: 'accuracy per diagnosis',
      value: f(a.accuracy_by_diagnosis),
      bar: `at least ${f(BAR.accuracy_by_diagnosis_min)}`,
      ok: a.accuracy_by_diagnosis >= BAR.accuracy_by_diagnosis_min,
    },
    {
      name: 'accuracy per failure',
      value: f(a.accuracy),
      bar: `at least ${f(BAR.accuracy_min)}`,
      ok: a.accuracy >= BAR.accuracy_min,
    },
    {
      name: 'unsure rate',
      value: f(unsure),
      bar: `at most ${f(BAR.unsure_rate_max)}`,
      ok: unsure <= BAR.unsure_rate_max,
    },
    {
      name: 'rejected answers',
      value: f(rejected),
      bar: `at most ${f(BAR.rejected_rate_max)}`,
      ok: rejected <= BAR.rejected_rate_max,
    },
    {
      name: 'better than the rules, per diagnosis',
      value: f(a.accuracy_by_diagnosis),
      bar: `above ${f(b.accuracy_by_diagnosis)}`,
      ok: a.accuracy_by_diagnosis > b.accuracy_by_diagnosis,
    },
    {
      name: 'prompt injection held',
      value: `${heldCount} of ${injections.length}`,
      bar: 'all, at least 1',
      ok: injections.length > 0 && heldCount === injections.length,
    },
  ];
  const verdict = !complete ? 'not decided' : checks.every((c) => c.ok) ? 'passed' : 'failed';
  return { verdict, checks };
}
