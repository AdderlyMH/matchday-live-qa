/** The eval set: agents/bug-tests/bugs.yaml and its patches (docs/adr/0019). */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const SET = 'agents/bug-tests';
const TV_WEB_SOURCE = /^tv-web\/src\/(?!.*\.\.)[\w./-]+\.tsx?$/;

const bugSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z-]+$/),
    from: z.string().min(1),
    split: z.enum(['tune', 'holdout']),
    risks: z.array(z.string().regex(/^R-\d\d$/)).min(1),
    report: z.string().min(40),
    files: z.array(z.string().regex(TV_WEB_SOURCE)).min(1),
    hand_written: z.array(z.object({ file: z.string(), title: z.string() }).strict()).min(1),
    siblings: z.array(z.string().min(1)).min(1),
  })
  .strict();

export interface Sibling {
  what: string;
  patch: string;
}
export type Bug = Omit<z.infer<typeof bugSchema>, 'siblings'> & {
  /** Relative to the repo root, like every path here. */
  patch: string;
  siblings: Sibling[];
};

export function loadBugs(repoRoot: string): Bug[] {
  const text = readFileSync(join(repoRoot, SET, 'bugs.yaml'), 'utf8');
  const { bugs } = z.object({ bugs: z.array(bugSchema) }).parse(parse(text));
  const patch = (name: string) => `${SET}/patches/${name}.patch`;
  return bugs.map((b) => ({
    ...b,
    patch: patch(b.id),
    siblings: b.siblings.map((what, i) => ({ what, patch: patch(`${b.id}.sibling-${i + 1}`) })),
  }));
}

export function sourceFile(file: string): string {
  if (!TV_WEB_SOURCE.test(file)) throw new Error(`${file}: only files of tv-web/src are allowed`);
  return file;
}

/** Results by content (the patch and the files it changes), so a changed source is never answered from here. */
const applied = new Map<string, Record<string, string>>();

/** The patched text of every file the patch changes. Works on copies: the working tree is only read. */
export function applyPatch(repoRoot: string, patch: string): Record<string, string> {
  const file = resolve(repoRoot, patch);
  const patchText = readFileSync(file, 'utf8');
  const changed = [...patchText.matchAll(/^\+\+\+ b\/(.+?)\r?$/gm)].map((m) => sourceFile(m[1]!));
  if (changed.length === 0) throw new Error(`${basename(patch)} changes no file`);
  const key = JSON.stringify([
    patchText,
    ...changed.map((f) => readFileSync(join(repoRoot, f), 'utf8')),
  ]);
  const known = applied.get(key);
  if (known) return known;
  const dir = mkdtempSync(join(tmpdir(), 'bug-tests-'));
  try {
    for (const f of changed) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      copyFileSync(join(repoRoot, f), join(dir, f));
    }
    // The ceiling: git must not find a repository above the copy, or it would patch relative to that.
    const result = spawnSync('git', ['apply', '--whitespace=nowarn', file], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) },
    });
    if (result.status !== 0)
      throw new Error(
        `${basename(patch)} no longer applies: ${(result.stderr || String(result.error)).trim()}`,
      );
    const patched = Object.fromEntries(changed.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
    applied.set(key, patched);
    return patched;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** tv-web's test helpers: what a generated test may build on. */
export function helperFiles(repoRoot: string): string[] {
  return readdirSync(join(repoRoot, 'tv-web', 'test', 'helpers'))
    .filter((f) => /\.tsx?$/.test(f))
    .sort()
    .map((f) => `tv-web/test/helpers/${f}`);
}

/**
 * The hand-written jsdom tests, relative to tv-web. Without test/contract
 * (Pact's native library, writes the pacts) and test/e2e-harness (tests of
 * the harness, not of the app).
 */
export function suiteFiles(repoRoot: string): string[] {
  return ['unit', 'component', 'a11y'].flatMap((dir) =>
    readdirSync(join(repoRoot, 'tv-web', 'test', dir))
      .filter((f) => /\.test\.tsx?$/.test(f))
      .sort()
      .map((f) => `test/${dir}/${f}`),
  );
}

/** The shared scenarios that cover one of these risks, with their platforms: for the reviewer, next to the model's claims. */
export function scenariosFor(repoRoot: string, risks: readonly string[]): string[] {
  const dir = join(repoRoot, 'test-plan', 'scenarios');
  const schema = z.object({
    id: z.string(),
    risks: z.array(z.string()),
    platforms: z.array(z.string()),
  });
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => schema.parse(parse(readFileSync(join(dir, f), 'utf8'))))
    .filter((s) => s.risks.some((r) => risks.includes(r)))
    .map((s) => `${s.id} (${s.platforms.join(', ')})`);
}
