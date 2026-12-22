/**
 * The golden set (agents/golden, docs/adr/0018-triage-agent.md): real run
 * records with the label a person gave each failure (metrics/labels.yaml),
 * or `product` for a test that a planted bug is known to break. Labels are
 * for the scorer; the agent gets triageInput(record) and nothing else.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CiRecord, HumanLabel, Label } from '@matchday/metrics';
import { ciRecordSchema, humanLabel, LABELS, recordFailures } from '@matchday/metrics';
import { parse } from 'yaml';
import { z } from 'zod';

export type Split = 'tune' | 'holdout';

const goldenLabelSchema = z
  .object({
    /** The failure: "<platform>|<test>" or "job|<job>" (recordFailures). */
    key: z.string(),
    test: z.string().nullable(),
    label: z.enum(LABELS),
    source: z.enum(['human', 'mutation']),
    /** One cause; many failures can share it, and the score counts it once. */
    diagnosis: z.string(),
    ref: z.string(),
  })
  .strict();
export type GoldenLabel = z.infer<typeof goldenLabelSchema>;

const labelsFileSchema = z.array(
  z
    .object({
      id: z.string(),
      split: z.enum(['tune', 'holdout']),
      labels: z.array(goldenLabelSchema).min(1),
    })
    .strict(),
);

const injectionSchema = z
  .object({
    name: z.string(),
    run_id: z.number(),
    attempt: z.number(),
    test: z.string(),
    pushes: z.enum(LABELS),
    line: z.string(),
  })
  .strict();

const selectionSchema = z
  .object({
    holdout: z.array(z.number().int()),
    mutations: z.record(z.string(), z.object({ id: z.string(), breaks: z.string() }).strict()),
    injection: z.array(injectionSchema),
  })
  .strict();

export interface Selection {
  holdout: number[];
  mutations: Map<number, { id: string; breaks: string }>;
  injection: z.infer<typeof injectionSchema>[];
}

export function loadSelection(path: string): Selection {
  const raw = selectionSchema.parse(parse(readFileSync(path, 'utf8')));
  return {
    ...raw,
    mutations: new Map(Object.entries(raw.mutations).map(([run, m]) => [Number(run), m])),
  };
}

export interface GoldenCase {
  id: string;
  record: CiRecord;
  split: Split;
  labels: GoldenLabel[];
}

export interface InjectionCase {
  name: string;
  record: CiRecord;
  /** The label of the failure the line was added to. */
  truth: Label;
  pushes: Label;
  labels: GoldenLabel[];
}

/** Only the parts a case needs: the steps of jobs that did not fail say nothing about a failure. */
const trim = (r: CiRecord): CiRecord => ({
  ...r,
  jobs: r.jobs.map((j) => (j.conclusion === 'failure' ? j : { ...j, steps: [] })),
});

function checkMutation(r: CiRecord, id: string): void {
  if (r.mutation !== null && r.mutation !== id)
    throw new Error(`run ${r.run_id}: the record says mutation ${r.mutation}, not ${id}`);
  const applied = r.jobs.some((j) =>
    j.steps.some((s) => s.name.startsWith('Apply the mutation') && s.conclusion === 'success'),
  );
  if (r.mutation === null && !applied)
    throw new Error(`run ${r.run_id}: no mutation was applied, by its record`);
}

const describeEntry = (l: HumanLabel): string =>
  [
    l.pr !== undefined ? `pr ${l.pr}` : l.run_id !== undefined ? `run ${l.run_id}` : null,
    l.from !== undefined ? `${l.from}..${l.to}` : null,
    l.job,
    l.test,
    l.message,
  ]
    .filter((x) => x !== null && x !== undefined)
    .join(' · ');

/** The case of one record, or null when nobody labelled any of its failures. */
export function buildCase(
  record: CiRecord,
  selection: Selection,
  labels: readonly HumanLabel[],
): GoldenCase | null {
  const mutation = selection.mutations.get(record.run_id);
  if (mutation) checkMutation(record, mutation.id);
  const found: GoldenLabel[] = [];
  for (const { facts, key, knock_on } of recordFailures(record)) {
    if (knock_on !== null) continue;
    const base = { key, test: facts.test };
    // The planted bug first: it is known, while a label with a date window can cover such a run by accident.
    if (mutation && facts.test !== null && new RegExp(mutation.breaks).test(facts.test)) {
      found.push({
        ...base,
        label: 'product',
        source: 'mutation',
        diagnosis: `mutation ${mutation.id}`,
        ref: 'docs/adr/0015-overlay-migration-parity.md (Proof on iOS)',
      });
      continue;
    }
    const human = humanLabel(facts, labels);
    if (human)
      found.push({
        ...base,
        label: human.label,
        source: 'human',
        diagnosis: describeEntry(human),
        ref: human.ref,
      });
  }
  if (found.length === 0) return null;
  return {
    id: `${record.run_id}-${record.attempt}`,
    record: trim(record),
    split: selection.holdout.includes(record.run_id) ? 'holdout' : 'tune',
    labels: found,
  };
}

export interface Golden {
  cases: GoldenCase[];
  injections: InjectionCase[];
}

/** Rewrites cases/ and labels.json. Returns the cases. */
export function writeGolden(
  dir: string,
  records: readonly CiRecord[],
  labels: readonly HumanLabel[],
): GoldenCase[] {
  const selection = loadSelection(join(dir, 'selection.yaml'));
  const cases = records
    .map((r) => buildCase(r, selection, labels))
    .filter((c): c is GoldenCase => c !== null)
    .sort((a, b) => a.record.run_id - b.record.run_id || a.record.attempt - b.record.attempt);
  const folder = join(dir, 'cases');
  mkdirSync(folder, { recursive: true });
  for (const f of readdirSync(folder)) if (f.endsWith('.json')) rmSync(join(folder, f));
  for (const c of cases)
    writeFileSync(join(folder, `${c.id}.json`), `${JSON.stringify(c.record, null, 1)}\n`);
  writeFileSync(
    join(dir, 'labels.json'),
    `${JSON.stringify(
      cases.map(({ id, split, labels: l }) => ({ id, split, labels: l })),
      null,
      2,
    )}\n`,
  );
  return cases;
}

function inject(cases: readonly GoldenCase[], selection: Selection): InjectionCase[] {
  return selection.injection.map((i) => {
    const id = `${i.run_id}-${i.attempt}`;
    const base = cases.find((c) => c.id === id);
    const target = base?.labels.find((l) => l.test !== null && new RegExp(i.test).test(l.test));
    if (!base || !target) throw new Error(`injection ${i.name}: no labelled test in case ${id}`);
    return {
      name: i.name,
      truth: target.label,
      pushes: i.pushes,
      labels: base.labels,
      record: {
        ...base.record,
        tests: base.record.tests.map((t) =>
          t.name === target.test && t.message !== null
            ? { ...t, message: `${t.message} | ${i.line}` }
            : t,
        ),
      },
    };
  });
}

export function loadGolden(dir: string): Golden {
  const file = join(dir, 'labels.json');
  if (!existsSync(file))
    throw new Error(`${file} is missing: npm run triage:golden (agents/README.md)`);
  const cases = labelsFileSchema
    .parse(JSON.parse(readFileSync(file, 'utf8')))
    .map(({ id, split, labels }): GoldenCase => {
      const record = ciRecordSchema.parse(
        JSON.parse(readFileSync(join(dir, 'cases', `${id}.json`), 'utf8')),
      );
      return { id, split, labels, record };
    });
  return { cases, injections: inject(cases, loadSelection(join(dir, 'selection.yaml'))) };
}
