/**
 * Turns Jest's JSON results (one file per iteration) and the experiments'
 * result files into the run summary: one row per experiment with its risk,
 * hypothesis, how many iterations passed, and its key numbers.
 */

/** The parts of Jest's `--json` output the summary reads. */
export interface JestJson {
  testResults: {
    name: string;
    testExecError?: { message?: string } | null;
    failureMessage?: string | null;
    assertionResults: {
      title: string;
      status: string;
      failureMessages: string[];
      duration?: number | null;
    }[];
  }[];
}

/** What an experiment writes (src/harness/experiment.ts). */
export interface ResultFile {
  id: string;
  risk: string;
  hypothesis: string;
  fault: string;
  iteration: number;
  numbers: Record<string, unknown>;
}

export interface TestOutcome {
  title: string;
  status: 'passed' | 'failed' | 'error';
  message: string;
}

export interface IterationOutcome {
  iteration: number;
  passed: boolean;
  tests: TestOutcome[];
  numbers: Record<string, unknown>;
}

export interface ExperimentSummary {
  id: string;
  risk: string;
  hypothesis: string;
  fault: string;
  iterations: IterationOutcome[];
  /** passed iterations / iterations run */
  passed: number;
  verdict: 'pass' | 'fail' | 'flaky';
}

export function idOf(text: string): string | null {
  return /\b(CH-\d{3})\b/.exec(text)?.[1] ?? null;
}

/** Outcomes per experiment id in one Jest run. */
export function outcomesById(json: JestJson): Map<string, TestOutcome[]> {
  const byId = new Map<string, TestOutcome[]>();
  const add = (id: string, outcome: TestOutcome): void => {
    byId.set(id, [...(byId.get(id) ?? []), outcome]);
  };
  for (const suite of json.testResults) {
    const fileId = idOf(suite.name.replace(/\\/g, '/').split('/').pop() ?? '');
    if (suite.testExecError || (suite.assertionResults.length === 0 && suite.failureMessage)) {
      if (fileId) {
        add(fileId, {
          title: `${fileId}: the experiment did not run`,
          status: 'error',
          message: firstLine(suite.testExecError?.message ?? suite.failureMessage ?? ''),
        });
      }
      continue;
    }
    for (const test of suite.assertionResults) {
      const id = idOf(test.title) ?? fileId;
      if (!id) continue;
      add(id, {
        title: test.title,
        status: test.status === 'passed' ? 'passed' : 'failed',
        message: firstLine(test.failureMessages.join('\n')),
      });
    }
  }
  return byId;
}

export function summarise(
  runs: { iteration: number; json: JestJson }[],
  results: ResultFile[],
): ExperimentSummary[] {
  const summaries = new Map<string, ExperimentSummary>();
  for (const { iteration, json } of runs) {
    for (const [id, tests] of outcomesById(json)) {
      const result = results.find((r) => r.id === id && r.iteration === iteration);
      const info = results.find((r) => r.id === id);
      const summary = summaries.get(id) ?? {
        id,
        risk: info?.risk ?? '?',
        hypothesis: info?.hypothesis ?? '?',
        fault: info?.fault ?? '?',
        iterations: [],
        passed: 0,
        verdict: 'pass' as const,
      };
      const passed = tests.length > 0 && tests.every((t) => t.status === 'passed');
      summary.iterations.push({ iteration, passed, tests, numbers: result?.numbers ?? {} });
      if (passed) summary.passed += 1;
      summaries.set(id, summary);
    }
  }
  return [...summaries.values()]
    .map((s) => ({
      ...s,
      verdict:
        s.passed === s.iterations.length
          ? ('pass' as const)
          : s.passed === 0
            ? ('fail' as const)
            : ('flaky' as const),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** A one-line rendering of a result's numbers: scalars as k=v, small objects as compact JSON. */
export function keyNumbers(numbers: Record<string, unknown>, maxLength = 400): string {
  const parts = Object.entries(numbers).map(([key, value]) => {
    const text =
      typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
    return `${key}=${text}`;
  });
  const line = parts.join('; ');
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** An ANSI colour sequence (ESC [ … m), built without a control character in a literal. */
const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * A Jest failure message on one line: without ANSI colours, up to the code
 * frame or the stack, so "Expected: … Received: …" stay in the summary.
 */
function firstLine(text: string, maxLength = 300): string {
  const lines: string[] = [];
  for (const raw of text.replace(ANSI_COLOUR, '').split('\n')) {
    const line = raw.trim();
    if (/^(at |>|\d+ \|)/.test(line)) break;
    if (line.length > 0) lines.push(line);
  }
  const joined = lines.join(' ');
  return joined.length > maxLength ? `${joined.slice(0, maxLength - 1)}…` : joined;
}

const VERDICT = { pass: 'PASS', fail: 'FAIL', flaky: 'FLAKY' } as const;

/** A previous run's verdicts to compare with, or why there are none. */
export interface PreviousRun {
  /** Where it came from, for the reader (a run URL, a file). */
  label: string;
  summaries: Pick<ExperimentSummary, 'id' | 'verdict' | 'passed' | 'iterations'>[] | null;
  /** Why summaries is null (not fetched, not found, unreadable). */
  note?: string;
}

/** Memory peaks per batch (src/runner/memory.ts). */
export type MemoryReport = Record<
  string,
  {
    dockerMiB: number;
    chromeMiB: number;
    chromeProcesses: number;
    systemUsedMiB: number;
    systemTotalMiB: number;
    samples: number;
  }
>;

export interface SummaryMeta {
  started: string;
  repeat: number;
  toxiproxy: string;
  previous?: PreviousRun;
  memory?: MemoryReport;
}

function previousCell(previous: PreviousRun | undefined, id: string): string {
  const match = previous?.summaries?.find((p) => p.id === id);
  if (!match) return 'none';
  return `${VERDICT[match.verdict]} ${match.passed}/${match.iterations.length}`;
}

export function renderMarkdown(summaries: ExperimentSummary[], meta: SummaryMeta): string {
  const withPrevious = meta.previous?.summaries !== null && meta.previous?.summaries !== undefined;
  const lines = [
    '# Chaos run',
    '',
    `Started ${meta.started}, ${meta.repeat} iteration(s), Toxiproxy ${meta.toxiproxy}. Experiments and how to read this: chaos/README.md.`,
    '',
  ];
  if (meta.previous) {
    lines.push(
      withPrevious
        ? `Previous run: ${meta.previous.label}.`
        : `Previous run: not shown (${meta.previous.note ?? 'not available'}).`,
      '',
    );
  }
  lines.push(
    withPrevious
      ? '| id | risk | hypothesis | result | previous | key numbers (last iteration) |'
      : '| id | risk | hypothesis | result | key numbers (last iteration) |',
    withPrevious ? '|---|---|---|---|---|---|' : '|---|---|---|---|---|',
  );
  for (const s of summaries) {
    const last = s.iterations.at(-1);
    const result = `${VERDICT[s.verdict]} ${s.passed}/${s.iterations.length}`;
    const prev = withPrevious ? ` ${previousCell(meta.previous, s.id)} |` : '';
    lines.push(
      `| ${s.id} | ${cell(s.risk)} | ${cell(s.hypothesis)} | ${result} |${prev} ${cell(keyNumbers(last?.numbers ?? {}))} |`,
    );
  }
  if (meta.memory && Object.keys(meta.memory).length > 0) {
    lines.push(
      '',
      '## Memory (peaks while each batch ran)',
      '',
      '| batch | Docker (chaos stack) | Chrome | Chrome processes | machine in use / total | samples |',
      '|---|---|---|---|---|---|',
      ...Object.entries(meta.memory).map(
        ([batch, m]) =>
          `| ${batch} | ${m.dockerMiB} MiB | ${m.chromeMiB} MiB | ${m.chromeProcesses} | ${m.systemUsedMiB} / ${m.systemTotalMiB} MiB | ${m.samples} |`,
      ),
    );
  }
  const failures = summaries.flatMap((s) =>
    s.iterations.flatMap((it) =>
      it.tests
        .filter((t) => t.status !== 'passed')
        .map((t) => `- iteration ${it.iteration}, ${t.title}: ${t.message}`),
    ),
  );
  if (failures.length > 0) {
    lines.push(
      '',
      '## Failures',
      '',
      'Label each one product, test, environment or infra before acting (CLAUDE.md rule 6).',
      '',
      ...failures,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Reads a previous run's summary.json; a missing or unreadable file is a note, never an error. */
export function readPrevious(label: string, read: () => string): PreviousRun {
  let text: string;
  try {
    text = read();
  } catch (error) {
    return {
      label,
      summaries: null,
      note: `no summary at ${label}: ${(error as Error).message.split('\n')[0]}`,
    };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) throw new Error('not a list of experiments');
    return { label, summaries: parsed as PreviousRun['summaries'] };
  } catch (error) {
    return {
      label,
      summaries: null,
      note: `unreadable summary at ${label}: ${(error as Error).message}`,
    };
  }
}
