/**
 * The parity comparer: the v1 and v2 traces of one scenario, step by step and
 * field by field. Every difference must be explained by exactly one entry of
 * allowed-differences.yaml; across a whole run every entry, and every id it
 * lists, must explain at least one difference (or it is stale).
 */
import type { AllowedDifference } from './allowed';
import { ELEMENT_FIELDS, STEP_FIELDS } from './allowed';
import type { Trace, TraceElement, TraceStep } from './trace';
import { INVARIANTS, traceKey } from './trace';

export interface Difference {
  /** The trace pair: <scenario>[-<variant>], for example VOTE-003-a. */
  key: string;
  /** Step index, or null for a difference in the trace as a whole (its steps, its scenario). */
  step: number | null;
  /** The v1 step's label (null for trace-level differences). */
  label: string | null;
  /** A step field (overlayVersion, requests, ...), elements.<field>, or a trace-level field (steps, scenario). */
  field: string;
  /** The shared id, for element fields. */
  id?: string;
  v1: unknown;
  v2: unknown;
}

/** JSON with object keys sorted, so two equal values always print the same. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

export function sameValue(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

/** The value an element field has in a step; `present` is false when the element is absent. */
function elementField(element: TraceElement | undefined, field: string): unknown {
  if (field === 'present') return element !== undefined;
  if (element === undefined) return null;
  return element[field as keyof TraceElement];
}

function diffSteps(key: string, a: TraceStep, b: TraceStep): Difference[] {
  const out: Difference[] = [];
  const add = (field: string, v1: unknown, v2: unknown, id?: string) => {
    if (!sameValue(v1, v2))
      out.push({ key, step: a.index, label: a.label, field, ...(id ? { id } : {}), v1, v2 });
  };
  for (const field of STEP_FIELDS) {
    if (field === 'invariants') {
      for (const code of INVARIANTS)
        add(`invariants.${code}`, a.invariants[code], b.invariants[code]);
    } else {
      add(field, a[field], b[field]);
    }
  }
  const ids = [...new Set([...Object.keys(a.elements), ...Object.keys(b.elements)])].sort();
  for (const id of ids) {
    const e1 = a.elements[id];
    const e2 = b.elements[id];
    if (e1 === undefined || e2 === undefined) {
      add('elements.present', e1 !== undefined, e2 !== undefined, id);
      continue;
    }
    for (const field of ELEMENT_FIELDS) {
      if (field !== 'present')
        add(`elements.${field}`, elementField(e1, field), elementField(e2, field), id);
    }
  }
  return out;
}

/** Every difference between a v1 trace and a v2 trace of the same scenario. */
export function diffTraces(v1: Trace, v2: Trace): Difference[] {
  const key = traceKey(v1);
  const out: Difference[] = [];
  const top = (field: string, a: unknown, b: unknown) => {
    if (!sameValue(a, b)) out.push({ key, step: null, label: null, field, v1: a, v2: b });
  };
  top('platform', v1.platform, v2.platform);
  top('scenario', v1.scenario, v2.scenario);
  top('variant', v1.variant, v2.variant);
  top('steps', v1.steps.length, v2.steps.length);
  const n = Math.min(v1.steps.length, v2.steps.length);
  for (let i = 0; i < n; i += 1) out.push(...diffSteps(key, v1.steps[i]!, v2.steps[i]!));
  return out;
}

/** The entry of `allowed` that explains `d` on `platform`, if any. */
export function explain(
  d: Difference,
  allowed: readonly AllowedDifference[],
  platform: string,
): AllowedDifference | undefined {
  // Invariant counts are never allowed to differ: a parity run must not trade one broken invariant for another.
  if (d.field.startsWith('invariants.') || d.step === null) return undefined;
  return allowed.find(
    (a) =>
      a.platform === platform &&
      a.field === d.field &&
      (a.ids === undefined || (d.id !== undefined && a.ids.includes(d.id))) &&
      sameValue(a.v1, d.v1) &&
      sameValue(a.v2, d.v2),
  );
}

export interface PairInput {
  key: string;
  v1?: Trace;
  v2?: Trace;
}

export interface PairResult {
  key: string;
  scenario: string;
  steps: number;
  /** Differences explained by allowed-differences.yaml, with the entry that explains each. */
  allowed: (Difference & { allowedBy: string })[];
  unexplained: Difference[];
  /** A pair that cannot be compared (a trace missing, the wrong overlay). */
  problem: string | null;
}

export interface ParityResult {
  pairs: PairResult[];
  /** Allowed differences (or ids of one) that explained nothing in this run. */
  unused: string[];
  ok: boolean;
}

export interface CompareOptions {
  platform: string;
  /** Fail on allowed differences that explained nothing (default true). Off for a partial run. */
  checkUnused?: boolean;
}

export function comparePairs(
  inputs: readonly PairInput[],
  allowed: readonly AllowedDifference[],
  options: CompareOptions,
): ParityResult {
  const used = new Map<string, Set<string>>();
  const pairs = [...inputs]
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((input): PairResult => {
      const scenario = input.v1?.scenario ?? input.v2?.scenario ?? input.key;
      const base = { key: input.key, scenario, allowed: [], unexplained: [] };
      if (!input.v1 || !input.v2) {
        const missing = input.v1 ? 'v2' : 'v1';
        return { ...base, steps: 0, problem: `no ${missing} trace for ${input.key}` };
      }
      if (input.v1.overlay !== 'v1' || input.v2.overlay !== 'v2') {
        return {
          ...base,
          steps: 0,
          problem: `${input.key}: the traces say overlay ${input.v1.overlay} and ${input.v2.overlay}, expected v1 and v2`,
        };
      }
      const result: PairResult = { ...base, steps: input.v1.steps.length, problem: null };
      for (const d of diffTraces(input.v1, input.v2)) {
        const entry = explain(d, allowed, options.platform);
        if (!entry) {
          result.unexplained.push(d);
          continue;
        }
        result.allowed.push({ ...d, allowedBy: entry.id });
        const ids = used.get(entry.id) ?? new Set<string>();
        ids.add(d.id ?? '');
        used.set(entry.id, ids);
      }
      return result;
    });

  const unused: string[] = [];
  if (options.checkUnused ?? true) {
    for (const a of allowed.filter((x) => x.platform === options.platform)) {
      const ids = used.get(a.id);
      if (!ids) {
        unused.push(
          `${a.id} (${a.field}) explained no difference: it is stale, remove or correct it`,
        );
        continue;
      }
      for (const id of a.ids ?? []) {
        if (!ids.has(id))
          unused.push(`${a.id} (${a.field}) lists ${id}, which never differed: remove it from ids`);
      }
    }
  }
  const ok =
    unused.length === 0 && pairs.every((p) => p.problem === null && p.unexplained.length === 0);
  return { pairs, unused, ok };
}

function short(value: unknown, max = 400): string {
  const text = stableJson(value) ?? 'undefined';
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** One line per difference: scenario, step, field, both values. */
export function formatDifference(d: Difference): string {
  const where = d.step === null ? 'trace' : `step ${d.step} (${d.label ?? ''})`;
  const field =
    d.id === undefined ? d.field : d.field.replace(/^elements\./, `elements["${d.id}"].`);
  return `${d.key} ${where}: ${field}: v1 ${short(d.v1)} | v2 ${short(d.v2)}`;
}
