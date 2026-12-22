import { z } from 'zod';
import { cleanMessage } from './redact';
import type { ChaosRecord, ExperimentRecord } from './types';
import { CHAOS_SCHEMA } from './types';

/** The parts of chaos/src/runner/summary.ts's ExperimentSummary a record keeps. */
const summarySchema = z.array(
  z.object({
    id: z.string(),
    verdict: z.enum(['pass', 'fail', 'flaky']),
    passed: z.number(),
    iterations: z.array(
      z.object({
        iteration: z.number(),
        passed: z.boolean(),
        tests: z.array(z.object({ title: z.string(), status: z.string(), message: z.string() })),
        numbers: z.record(z.string(), z.unknown()),
      }),
    ),
  }),
);

export interface ChaosInput {
  meta: Omit<
    ChaosRecord,
    | 'schema'
    | 'kind'
    | 'recorded_at'
    | 'source'
    | 'problems'
    | 'job_conclusion'
    | 'experiments'
    | 'ch003_p95_ms'
  >;
  /** The parsed summary.json, or undefined when there was none. */
  summary: unknown;
  jobConclusion: string | null;
  source: 'live' | 'backfill';
  now: Date;
  problems: string[];
}

/** Numbers at any depth as dotted keys (attempt_ms.p95), at most `max`. */
export function flattenNumbers(value: Record<string, unknown>, max = 20): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (node: Record<string, unknown>, prefix: string): void => {
    for (const [key, child] of Object.entries(node)) {
      if (Object.keys(out).length >= max) return;
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof child === 'number' && Number.isFinite(child)) out[path] = child;
      else if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
        walk(child as Record<string, unknown>, path);
      }
    }
  };
  walk(value, '');
  return out;
}

function p95Of(numbers: Record<string, unknown>): number | null {
  const attempt = numbers.attempt_ms as { p95?: unknown } | undefined;
  return typeof attempt?.p95 === 'number' ? attempt.p95 : null;
}

export function buildChaosRecord(input: ChaosInput): ChaosRecord {
  const problems = [...input.problems];
  let experiments: ExperimentRecord[] = [];
  let ch003: number | null = null;
  if (input.summary === undefined) {
    problems.push('no chaos summary to read');
  } else {
    const parsed = summarySchema.safeParse(input.summary);
    if (!parsed.success) {
      problems.push(`chaos summary unreadable: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
    } else {
      experiments = parsed.data.map((summary) => {
        const last = summary.iterations.at(-1);
        return {
          id: summary.id,
          verdict: summary.verdict,
          passed: summary.passed,
          iterations: summary.iterations.length,
          numbers: flattenNumbers(last?.numbers ?? {}),
          failures: summary.iterations
            .flatMap((it) =>
              it.tests
                .filter((t) => t.status !== 'passed')
                .map(
                  (t) => `iteration ${it.iteration}: ${cleanMessage(t.message, 300) ?? t.title}`,
                ),
            )
            .slice(0, 10),
        };
      });
      const p95s = (parsed.data.find((s) => s.id === 'CH-003')?.iterations ?? [])
        .map((it) => p95Of(it.numbers))
        .filter((n): n is number => n !== null);
      ch003 = p95s.length > 0 ? Math.max(...p95s) : null;
    }
  }
  return {
    schema: CHAOS_SCHEMA,
    kind: 'chaos',
    ...input.meta,
    recorded_at: input.now.toISOString(),
    source: input.source,
    problems,
    job_conclusion: input.jobConclusion,
    experiments,
    ch003_p95_ms: ch003,
  };
}
