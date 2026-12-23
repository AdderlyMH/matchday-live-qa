/**
 * What the hand-written tests catch, in the same sandbox: on the fixed code
 * (all must pass), on every bug (its own tests must fail, or the bug is not
 * there) and on every sibling fault (what a generated test could add).
 */
import type { Bug } from './bugs';
import { applyPatch, suiteFiles } from './bugs';
import { CONTAINERS, mapPool } from './pool';
import type { RanTest, Sandbox } from './sandbox';
import { readJest } from './sandbox';

export interface SiblingBaseline {
  what: string;
  /** Caught by the tests a person wrote for this bug. */
  own: boolean;
  /** Caught by any of tv-web's unit, component and a11y tests. */
  suite: boolean;
}
export interface HandWritten {
  /** Why the eval set does not hold. Empty: it does. */
  problems: string[];
  /** Per bug id. */
  siblings: Record<string, SiblingBaseline[]>;
}

export async function handWritten(
  sandbox: Sandbox,
  repoRoot: string,
  bugs: readonly Bug[],
): Promise<HandWritten> {
  const tests = suiteFiles(repoRoot);
  const jobs = [
    { bug: null, sibling: null, patch: null },
    ...bugs.flatMap((bug) => [
      { bug, sibling: null, patch: bug.patch },
      ...bug.siblings.map((sibling) => ({ bug, sibling, patch: sibling.patch })),
    ]),
  ];
  const runs = await mapPool(CONTAINERS, jobs, async ({ patch }) =>
    readJest(await sandbox.jest(patch ? applyPatch(repoRoot, patch) : {}, tests)),
  );
  const own = (bug: Bug, failed: readonly RanTest[]) =>
    failed.filter((t) =>
      bug.hand_written.some((h) => h.file === t.file && t.title.startsWith(h.title)),
    );
  const problems: string[] = [];
  const siblings: Record<string, SiblingBaseline[]> = Object.fromEntries(
    bugs.map((b) => [b.id, []]),
  );
  jobs.forEach(({ bug, sibling, patch }, i) => {
    const run = runs[i]!;
    const what = patch ?? 'the fixed code';
    if (run.kind === 'broken') {
      problems.push(`${what}: the hand-written tests did not run: ${run.why}`);
      return;
    }
    const failed = run.tests.filter((t) => !t.passed);
    if (!bug) {
      for (const t of failed) problems.push(`fails on the fixed code: ${t.file}: ${t.title}`);
    } else if (sibling) {
      siblings[bug.id]!.push({
        what: sibling.what,
        own: own(bug, failed).length > 0,
        suite: failed.length > 0,
      });
    } else if (own(bug, failed).length === 0) {
      problems.push(`${bug.id}: its hand-written tests do not catch it`);
    }
  });
  return { problems, siblings };
}
