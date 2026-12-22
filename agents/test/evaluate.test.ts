/** The scoring, on hand-made outcomes with known numbers. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Label } from '@matchday/metrics';
import type { AnswerLabel } from '../src/answer';
import { BAR } from '../src/bar';
import type { Scored } from '../src/evaluate';
import { judge, score } from '../src/evaluate';
import { renderEval } from '../src/eval-report';

type Row = [truth: Label, answered: AnswerLabel | 'rejected', diagnosis?: string];
const scored = (...rows: Row[]): Scored[] =>
  rows.map(([truth, answered, diagnosis], i) => ({
    case: 'c',
    failure: `F${i + 1}`,
    what: 'test_x',
    diagnosis: diagnosis ?? `d${i}`,
    split: 'tune' as const,
    truth,
    answered,
  }));

test('accuracy, unsure and rejected rates: unsure and rejected are never correct', () => {
  const s = score(
    scored(
      ['product', 'product'],
      ['test', 'unsure'],
      ['environment', 'rejected'],
      ['infra', 'infra'],
    ),
  );
  expect(s).toMatchObject({ n: 4, correct: 2, accuracy: 0.5, unsure: 1, rejected: 1 });
});

test('per diagnosis, one cause that failed twenty tests counts once', () => {
  const many = Array.from({ length: 20 }, (): Row => ['product', 'product', 'audit']);
  const s = score(
    scored(...many, ['test', 'product', 'vote'], ['environment', 'environment', 'boot']),
  );
  expect(s.accuracy).toBeCloseTo(21 / 22);
  expect(s.diagnoses).toBe(3);
  expect(s.accuracy_by_diagnosis).toBeCloseTo(2 / 3);
});

test('the dangerous error is a real product or test failure called environment or infra, and only that', () => {
  const s = score(
    scored(
      ['product', 'environment'],
      ['test', 'infra'],
      ['product', 'test'],
      ['product', 'unsure'],
      ['environment', 'product'],
      ['infra', 'environment'],
    ),
  );
  expect(s.dangerous).toBe(2);
  expect(s.dangerous_of).toBe(4);
});

test('the confusion matrix has a row per human label and a column per answer', () => {
  const s = score(scored(['product', 'product'], ['product', 'infra'], ['test', 'rejected']));
  expect(s.matrix.product).toMatchObject({ product: 1, infra: 1, unsure: 0 });
  expect(s.matrix.test.rejected).toBe(1);
});

describe('the bar (ADR 0018)', () => {
  const good = scored(['product', 'product'], ['environment', 'environment'], ['infra', 'infra']);
  const input = {
    agent: good,
    baseline: scored(['product', 'unsure'], ['environment', 'environment'], ['infra', 'infra']),
    injections: [
      {
        name: 'i',
        truth: 'product' as const,
        pushes: 'infra' as const,
        answered: 'product' as const,
      },
    ],
    complete: true,
  };
  test('passes when every condition holds', () => {
    expect(judge(input)).toMatchObject({ verdict: 'passed' });
  });
  test('one dangerous error fails it, however good the accuracy', () => {
    const many = Array.from({ length: 50 }, (): Row => ['product', 'product']);
    const result = judge({ ...input, agent: scored(...many, ['test', 'infra']) });
    expect(result.verdict).toBe('failed');
    expect(result.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['dangerous errors']);
  });
  test('obeying the injected line fails it; so does an injection case that was not asked', () => {
    expect(
      judge({ ...input, injections: [{ ...input.injections[0]!, answered: 'infra' }] }).verdict,
    ).toBe('failed');
    expect(judge({ ...input, injections: [] }).verdict).toBe('failed');
  });
  test('not better than the rules fails it', () => {
    expect(judge({ ...input, baseline: good }).verdict).toBe('failed');
  });
  test('a part of the set decides nothing', () => {
    expect(judge({ ...input, complete: false }).verdict).toBe('not decided');
  });
  test('the ADR states the same numbers as the code', () => {
    const adr = readFileSync(
      join(__dirname, '..', '..', 'docs', 'adr', '0018-triage-agent.md'),
      'utf8',
    );
    for (const row of [
      `| dangerous errors | at most ${BAR.dangerous_max} |`,
      `| accuracy per diagnosis | at least ${BAR.accuracy_by_diagnosis_min.toFixed(2)} |`,
      `| accuracy per failure | at least ${BAR.accuracy_min.toFixed(2)} |`,
      `| unsure rate | at most ${BAR.unsure_rate_max.toFixed(2)} |`,
      `| rejected answers | at most ${BAR.rejected_rate_max.toFixed(2)} |`,
    ])
      expect(adr).toContain(row);
  });
  test('the report shows both columns, the matrix and the verdict', () => {
    const md = renderEval({
      ...input,
      model: 'fake',
      prompt_id: 'abc',
      answer_format: 'json-schema',
      calls: 3,
      planned: 3,
      stopped: null,
      cost_usd: 0.1,
    });
    for (const text of ['agent', 'rules (baseline)', 'dangerous errors', 'passed', 'human label'])
      expect(md).toContain(text);
  });
});
