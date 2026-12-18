/**
 * The parity trace: what a member could see and what the client sent, one
 * entry per scenario step, for one run of one scenario with one overlay
 * version. Written by the tv-web e2e harness (tv-web/e2e/harness/parity.ts)
 * to reports/parity/<platform>/<scenario>.<overlay>.json; read and compared
 * here. The format is documented in test-plan/parity/README.md.
 */
import { z } from 'zod';

export const TRACE_FORMAT = 1;

/** One element with a shared id (test-plan/element-ids.md) in one DOM state. */
export const TraceElementSchema = z.strictObject({
  /** Tag name, lowercase. */
  tag: z.string(),
  /**
   * The nearest ancestor with a shared id, then the tags between it and the
   * element: "app-root/main" (the element sits in a <main> inside app-root).
   * "/" plus tags when no ancestor has a shared id.
   */
  path: z.string(),
  /** Laid out with a non-empty box and not hidden by CSS. */
  visible: z.boolean(),
  /** Its own text, a descendant with a shared id written {id} (it has its own entry); whitespace collapsed. */
  text: z.string(),
  /** The attributes that change what assistive technology or the D-pad sees. */
  attrs: z.record(z.string(), z.string()),
});
export type TraceElement = z.infer<typeof TraceElementSchema>;

export const TraceRequestSchema = z.strictObject({
  method: z.string(),
  path: z.string(),
  /** Query parameters, keys sorted. */
  query: z.record(z.string(), z.string()),
  /** Only the headers that matter, lowercase names; Idempotency-Key values replaced by <key-N>. */
  headers: z.record(z.string(), z.string()),
  /** Parsed JSON body, the raw text if it is not JSON, null without a body. */
  body: z.unknown(),
});
export type TraceRequest = z.infer<typeof TraceRequestSchema>;

/** A WebSocket the client opened: its path and the resume parameters. */
export const TraceConnectionSchema = z.strictObject({
  path: z.string(),
  since: z.string().nullable(),
  /** "<run>" for the session's run, "<other-run>" for any other value, null when absent. */
  run: z.string().nullable(),
});
export type TraceConnection = z.infer<typeof TraceConnectionSchema>;

export const INVARIANTS = ['I1', 'I2', 'I3', 'I4'] as const;

export const TraceStepSchema = z.strictObject({
  index: z.int().min(0),
  /** What the step did: "launch", "advance t+0ms: ad_break_end, poll_open", "press ArrowDown", ... */
  label: z.string(),
  /** data-overlay-version of the page (null when absent). */
  overlayVersion: z.string().nullable(),
  /** Shared ids present, in DOM order. */
  order: z.array(z.string()),
  elements: z.record(z.string(), TraceElementSchema),
  /** Shared id (or tag name) of document.activeElement at the end of the step. */
  focus: z.string().nullable(),
  /** Every distinct focus the recorder saw during the step, in order (repeats collapsed). */
  focusPath: z.array(z.string().nullable()),
  /** The announcer's text at the end of the step (null when absent). */
  announcer: z.string().nullable(),
  /** Every new announcer text during the step, in order. */
  announced: z.array(z.string()),
  /** New recorder invariant violations during the step, by code (I1-I4); all 0 when nothing broke. */
  invariants: z.strictObject({ I1: z.int(), I2: z.int(), I3: z.int(), I4: z.int() }),
  /** Every request the client sent during the step, in a canonical order (excluded ones: README). */
  requests: z.array(TraceRequestSchema),
  /** Every WebSocket the client opened during the step, in order. */
  connections: z.array(TraceConnectionSchema),
});
export type TraceStep = z.infer<typeof TraceStepSchema>;

export const TraceSchema = z.strictObject({
  format: z.literal(TRACE_FORMAT),
  platform: z.string(),
  /** Scenario id, for example VOTE-003. */
  scenario: z.string(),
  /** The arrival variant for order: both scenarios (a or b), null otherwise. */
  variant: z.string().nullable(),
  /** The overlay version the run started with. */
  overlay: z.enum(['v1', 'v2']),
  /** The test's full name (JUnit). */
  test: z.string(),
  steps: z.array(TraceStepSchema),
});
export type Trace = z.infer<typeof TraceSchema>;

/** The file name of a trace: <scenario>[-<variant>].<overlay>.json */
export function traceKey(trace: Pick<Trace, 'scenario' | 'variant'>): string {
  return trace.variant === null ? trace.scenario : `${trace.scenario}-${trace.variant}`;
}

export function traceFileName(trace: Pick<Trace, 'scenario' | 'variant' | 'overlay'>): string {
  return `${traceKey(trace)}.${trace.overlay}.json`;
}

/** Parses a trace file's text; throws an Error naming the file and the first bad fields. */
export function parseTrace(text: string, file: string): Trace {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: not JSON (${(error as Error).message})`, { cause: error });
  }
  const parsed = TraceSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`${file}: not a parity trace (format ${TRACE_FORMAT}): ${issues.join('; ')}`);
  }
  return parsed.data;
}
