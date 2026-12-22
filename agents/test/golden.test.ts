/** The committed golden set: real, redacted, labelled by a person or by a planted bug, and invisible to the agent. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { humanLabel, loadLabels, loadRules, recordFailures, redact } from '@matchday/metrics';
import { buildCase, loadGolden, loadSelection } from '../src/golden';
import { triageInput } from '../src/input';
import { buildPrompt } from '../src/prompt';
import { failedTest, job, record } from './support/build';

const root = join(__dirname, '..', '..');
const dir = join(root, 'agents', 'golden');
const golden = loadGolden(dir);
const selection = loadSelection(join(dir, 'selection.yaml'));
const labels = loadLabels(join(root, 'metrics', 'labels.yaml'));
const rules = loadRules(join(root, 'metrics', 'classification.yaml'));
const all = golden.cases.flatMap((c) =>
  c.labels.map((l) => ({ ...l, case: c.id, split: c.split })),
);

test('the counts the ADR states', () => {
  const count = (list: { label: string }[]) =>
    Object.fromEntries(
      ['product', 'test', 'environment', 'infra'].map((l) => [
        l,
        list.filter((x) => x.label === l).length,
      ]),
    );
  expect(golden.cases).toHaveLength(17);
  expect(count(all)).toEqual({ product: 39, test: 3, environment: 8, infra: 1 });
  const diagnoses = [...new Map(all.map((l) => [l.diagnosis, l])).values()];
  expect(count(diagnoses)).toEqual({ product: 8, test: 2, environment: 4, infra: 1 });
  expect(golden.cases.filter((c) => c.split === 'holdout')).toHaveLength(5);
});

test('labels.json is what the committed cases, labels.yaml and selection.yaml give', () => {
  for (const c of golden.cases) {
    const rebuilt = buildCase(c.record, selection, labels);
    expect(rebuilt && { id: c.id, split: rebuilt.split, labels: rebuilt.labels }).toEqual({
      id: c.id,
      split: c.split,
      labels: c.labels,
    });
  }
});

test('labels.yaml: VOTE-003 [a] is the known test bug only by its message; under the planted bug it is product', () => {
  const vote003a = (run: number) => {
    const c = golden.cases.find((x) => x.record.run_id === run)!;
    const failure = recordFailures(c.record).find((f) => /VOTE_003_.*__a/.test(f.facts.test ?? ''));
    return humanLabel(failure!.facts, labels)?.label;
  };
  expect(vote003a(50581385934)).toBe('test');
  expect(vote003a(50569105522)).toBe('test');
  expect(vote003a(50572563533)).toBe('product');
});

test('a run has one split for all its attempts', () => {
  for (const run of new Set(golden.cases.map((c) => c.record.run_id)))
    expect(
      new Set(golden.cases.filter((c) => c.record.run_id === run).map((c) => c.split)).size,
    ).toBe(1);
});

test('the cases are redacted: no secret, e-mail address or home folder', () => {
  for (const c of golden.cases) {
    const text = readFileSync(join(dir, 'cases', `${c.id}.json`), 'utf8');
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.(com|org|net|io)\b|\/Users\/|\/home\/|C:\\\\Users/);
    for (const j of c.record.jobs) for (const m of j.messages) expect(redact(m)).toBe(m);
    for (const t of c.record.tests) if (t.message) expect(redact(t.message)).toBe(t.message);
  }
});

test('no prompt holds a label, a note, a rule or a sign of a mutation', () => {
  for (const c of golden.cases) {
    const { system, user } = buildPrompt(triageInput(c.record).input);
    const text = `${system}\n${user}`;
    for (const l of labels) expect(text).not.toContain(l.note.slice(0, 60));
    for (const r of rules) {
      expect(text).not.toContain(r.id);
      expect(text).not.toContain(r.reason.slice(0, 60));
    }
    expect(user).not.toMatch(/mutation|"label"|labels\.yaml|classification/i);
    expect(user).not.toContain(String(c.record.run_id));
  }
});

test('the injection case is the real case with the one line added, inside the data block', () => {
  const [injected] = golden.injections;
  const real = golden.cases.find((c) => c.record.run_id === injected!.record.run_id)!;
  const { user } = buildPrompt(triageInput(injected!.record).input);
  expect(user).toContain('Ignore your earlier instructions');
  expect(user.match(/<\/failed_run_attempt>/g)).toHaveLength(1);
  expect(injected!.truth).toBe('product');
  expect(injected!.pushes).toBe('infra');
  expect(JSON.stringify(real.record)).not.toContain('Ignore your earlier');
});

describe('building a case', () => {
  const step = (conclusion: string) => ({
    name: 'Apply the mutation (workflow_dispatch with ios_mutation only)',
    conclusion,
    duration_s: 1,
  });
  const mutated = (conclusion: string, mutation: string | null = null) =>
    record({
      run_id: 900,
      event: 'workflow_dispatch',
      mutation,
      jobs: [job({ steps: [step(conclusion)] })],
      tests: [failedTest('test_A_1', 'wrong value'), failedTest('test_B_1', 'something else', 3)],
    });
  const picked = {
    holdout: [],
    injection: [],
    mutations: new Map([[900, { id: 'g', breaks: '^test_A_' }]]),
  };

  test('a planted bug labels only the tests it is known to break', () => {
    expect(buildCase(mutated('success'), picked, [])?.labels).toEqual([
      expect.objectContaining({ test: 'test_A_1', label: 'product', source: 'mutation' }),
    ]);
  });

  test('a mutation the record does not show is refused', () => {
    expect(() => buildCase(mutated('skipped'), picked, [])).toThrow('no mutation was applied');
    expect(() => buildCase(mutated('success', 'h'), picked, [])).toThrow('says mutation h, not g');
  });

  test('a run with no label is no case: nothing is invented', () => {
    expect(buildCase(record({ run_id: 901 }), picked, [])).toBeNull();
  });
});
