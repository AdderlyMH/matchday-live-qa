import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseDocument } from 'yaml';
import type { z } from 'zod';
import { ScenarioSchema } from './schema';
import type { Scenario } from './schema';

export interface ScenarioIssue {
  /** Path to the bad field, for example `timeline[1].payload.poll_id`; `(root)` for the whole file. */
  path: string;
  message: string;
}

/** A scenario file that cannot be used. The message names the file and every bad field. */
export class ScenarioError extends Error {
  constructor(
    readonly file: string,
    readonly issues: ScenarioIssue[],
  ) {
    super(
      `Invalid scenario ${file}:\n` + issues.map((i) => `  - ${i.path}: ${i.message}`).join('\n'),
    );
    this.name = 'ScenarioError';
  }
}

export class ScenarioNotFoundError extends Error {
  constructor(readonly scenario: string) {
    super(`scenario not found: ${scenario}`);
    this.name = 'ScenarioNotFoundError';
  }
}

/** Scenario names are file names without folders, so a request cannot escape the scenarios folder. */
export const SCENARIO_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*(\.ya?ml)?$/;

export function formatPath(segments: readonly PropertyKey[]): string {
  if (segments.length === 0) return '(root)';
  return segments
    .map((segment, i) => {
      if (typeof segment === 'number') return `[${segment}]`;
      const key = String(segment);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return i === 0 ? key : `.${key}`;
      return `[${JSON.stringify(key)}]`;
    })
    .join('');
}

/** Parses and validates scenario YAML. `file` is used only in error messages. */
export function parseScenario(text: string, file: string): Scenario {
  // prettyErrors puts "at line L, column C" in the first line of each message.
  const doc = parseDocument(text, { prettyErrors: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new ScenarioError(
      file,
      doc.errors.map((e) => ({
        path: '(yaml)',
        message: e.message.split('\n')[0]!.replace(/:$/, ''),
      })),
    );
  }

  const result = ScenarioSchema.safeParse(doc.toJS());
  if (!result.success) {
    throw new ScenarioError(file, result.error.issues.map(toIssue));
  }
  return result.data;
}

function toIssue(issue: z.core.$ZodIssue): ScenarioIssue {
  // A bad record key (for example a flag name) carries the real reason in nested issues.
  const message =
    issue.code === 'invalid_key'
      ? `invalid key: ${issue.issues.map((i) => i.message).join('; ')}`
      : issue.message;
  return { path: formatPath(issue.path), message };
}

/** Resolves a scenario name (with or without `.yaml`) to a file under `dir`. */
export function scenarioFile(dir: string, name: string): string {
  if (!SCENARIO_NAME_PATTERN.test(name)) throw new ScenarioNotFoundError(name);
  const fileName = /\.ya?ml$/.test(name) ? name : `${name}.yaml`;
  return path.join(dir, fileName);
}

export function loadScenarioFile(dir: string, name: string): Scenario {
  const file = scenarioFile(dir, name);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ScenarioNotFoundError(name);
    throw error;
  }
  return parseScenario(text, path.basename(file));
}
