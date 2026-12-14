import { parseDocument } from 'yaml';
import type { z } from 'zod';
import type { Problem } from './types';

/** `steps[1].at`, `[0].owner`, or `(root)` for an issue on the whole document. */
export function formatPath(issuePath: readonly PropertyKey[]): string {
  let out = '';
  for (const key of issuePath) {
    out += typeof key === 'number' ? `[${key}]` : out === '' ? String(key) : `.${String(key)}`;
  }
  return out === '' ? '(root)' : out;
}

export function issuesToProblems(
  file: string,
  issues: readonly z.core.$ZodIssue[],
  code: string,
  prefix: readonly PropertyKey[] = [],
): Problem[] {
  return issues.map((issue) => ({
    level: 'error',
    code,
    file,
    message: `${file}: ${formatPath([...prefix, ...issue.path])}: ${issue.message}`,
  }));
}

/** Parses YAML text; a syntax error becomes one problem naming the file. */
export function readYaml(
  text: string,
  file: string,
  code: string,
): { ok: true; value: unknown } | { ok: false; problem: Problem } {
  const doc = parseDocument(text);
  const error = doc.errors[0];
  if (error) {
    const message = `${file}: not valid YAML: ${error.message.split('\n')[0]}`;
    return { ok: false, problem: { level: 'error', code, file, message } };
  }
  return { ok: true, value: doc.toJS() as unknown };
}
