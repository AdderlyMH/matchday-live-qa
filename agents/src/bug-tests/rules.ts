/**
 * The repo's test rules, checked on a generated test (CLAUDE.md, rules 1-7).
 * Sleeps, skips and types are checked by the repo's own ESLint and tsc, in
 * the sandbox; this file adds what those cannot see. Rule 1 (invented names
 * only) is left to the reviewer: a list of real names would break it itself.
 */
import type { StaticOutput } from './sandbox';

const ALLOWED_IMPORT =
  /^(\.\.\/\.\.\/src\/[\w./-]+|\.\.\/helpers\/[\w-]+|react|@testing-library\/(react|user-event))$/;

const BANNED: [RegExp, string][] = [
  [
    /\bjest\s*\.\s*(mock|doMock|unmock|setMock|setTimeout|retryTimes|requireActual)\b/,
    'is not allowed in a test here',
  ],
  [/\bto(Match|ThrowErrorMatching)(Inline)?Snapshot\b/, 'snapshot: assert the value itself'],
  [/eslint-(disable|enable)/, 'switches a rule off'],
  [/@ts-(ignore|expect-error|nocheck)/, 'silences a type error'],
  [/\b[A-Z]{2,}-\d{3}\b/, 'a scenario id: this test does not implement a shared scenario'],
];

export function textProblems(code: string): string[] {
  const problems: string[] = [];
  const names = [
    ...code.matchAll(/\bfrom\s*(['"`])(.*?)\1/g),
    ...code.matchAll(/\b(?:import|require)\s*\(?\s*(['"`])(.*?)\1/g),
  ].map((m) => m[2]!);
  for (const name of new Set(names))
    if (!ALLOWED_IMPORT.test(name) || name.includes('/../')) problems.push(`rule: imports ${name}`);
  if (/\b(import|require)\s*\(\s*[^'"`\s]/.test(code)) problems.push('rule: a computed import');
  for (const [pattern, why] of BANNED) {
    const found = pattern.exec(code);
    if (found) problems.push(`rule: ${found[0]}: ${why}`);
  }
  return problems;
}

/** Per test file (relative to tv-web), what ESLint and tsc said. Throws when either did not do its job. */
export function staticProblems(
  output: StaticOutput,
  files: readonly string[],
): Record<string, string[]> {
  const failed = (why: string) =>
    new Error(`the static check did not work: ${why} ${output.stderr ?? ''}`.trim());
  if (!output.eslint) throw failed('ESLint gave no report');
  const types = [...output.tsc.matchAll(/^(\S+?)\((\d+),\d+\): error (TS\d+: .*)$/gm)].map((m) => ({
    file: m[1]!,
    text: `types: line ${m[2]}: ${m[3]}`,
  }));
  if (output.tscCode !== 0 && !types.some((t) => files.includes(t.file)))
    throw failed(output.tsc.slice(0, 300));
  return Object.fromEntries(
    files.map((file) => {
      const linted = output.eslint!.find((r) => r.filePath.endsWith(`/tv-web/${file}`));
      if (!linted) throw failed(`${file} was not linted`);
      return [
        file,
        [
          ...linted.messages
            .filter((m) => m.severity === 2)
            .map((m) => `lint: ${m.ruleId ?? 'syntax'} line ${m.line ?? '?'}: ${m.message}`),
          ...types.filter((t) => t.file === file).map((t) => t.text),
        ],
      ];
    }),
  );
}
