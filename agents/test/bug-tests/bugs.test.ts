/**
 * The eval set of the bug-to-tests agent (docs/adr/0019). This is the CI check
 * that a patch still applies: it runs in `npm run test:ci` of this workspace.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyPatch, helperFiles, loadBugs, suiteFiles } from '../../src/bug-tests/bugs';
import { bugInput, buildBugPrompt } from '../../src/bug-tests/prompt';

const ROOT = resolve(__dirname, '..', '..', '..');
const bugs = loadBugs(ROOT);
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const patches = bugs.flatMap((b) => [
  { bug: b.id, patch: b.patch },
  ...b.siblings.map((s) => ({ bug: b.id, patch: s.patch })),
]);

test('eight bugs, three held out: one per source', () => {
  expect(bugs).toHaveLength(8);
  expect(bugs.filter((b) => b.split === 'holdout').map((b) => b.id)).toEqual([
    'early-connected',
    'vote-on-focus',
    'new-key-on-retry',
  ]);
});

test.each(patches)('$patch still applies, and changes only tv-web/src', ({ patch }) => {
  const files = applyPatch(ROOT, patch);
  expect(Object.keys(files).length).toBeGreaterThan(0);
  for (const [file, text] of Object.entries(files)) {
    expect(file).toMatch(/^tv-web\/src\//);
    expect(text).not.toBe(read(file));
  }
});

test('a patch that no longer fits is an error that names it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bug-tests-stale-'));
  const stale = join(dir, 'stale.patch');
  writeFileSync(
    stale,
    read('agents/bug-tests/patches/ad-state-playing.patch').replace(
      "-  ad: 'ad',",
      "-  ad: 'was',",
    ),
  );
  try {
    expect(() => applyPatch(ROOT, stale)).toThrow(/stale\.patch no longer applies/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test.each(bugs)('$id: the patched files are among the files the model is given', (bug) => {
  expect(bug.files).toEqual(expect.arrayContaining(Object.keys(applyPatch(ROOT, bug.patch))));
});

test.each(bugs)('$id: its hand-written tests exist where the set says', (bug) => {
  for (const { file } of bug.hand_written) expect(suiteFiles(ROOT)).toContain(file);
});

describe('what the model sees', () => {
  /** The name of every existing tv-web test, as written (group headings are common phrases). */
  const titles = suiteFiles(ROOT).flatMap((file) =>
    [...read(`tv-web/${file}`).matchAll(/\btest\(\s*(['"`])(.{12,}?)\1,/g)].map((m) => m[2]!),
  );

  test.each(bugs)(
    '$id: the report, the fixed source and the helpers, and nothing that answers',
    (bug) => {
      const { system, user } = buildBugPrompt(bugInput(ROOT, bug));
      const text = `${system}\n${user}`;
      for (const file of [...bug.files, ...helperFiles(ROOT)]) expect(user).toContain(read(file));

      // No line that only a patch has: neither the bug's, nor a sibling's.
      const fixed = bug.files.map(read).join('\n');
      for (const patch of [bug.patch, ...bug.siblings.map((s) => s.patch)]) {
        const added = read(patch)
          .split('\n')
          .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
          .map((l) => l.slice(1).trim())
          .filter((l) => l.length > 12 && !fixed.includes(l));
        for (const line of added) expect(text).not.toContain(line);
        expect(text).not.toContain('@@ -');
      }
      // No existing test, and nothing else of the set.
      expect(user).not.toMatch(/(?<!\.)\b(test|describe)(\.each)?\(/);
      expect(titles.length).toBeGreaterThan(100);
      for (const title of titles) expect(text).not.toContain(title);
      for (const other of [bug.id, bug.from, ...bug.siblings.map((s) => s.what)])
        expect(text).not.toContain(other);
      expect(text).not.toMatch(/holdout|held out|mutation|sibling/i);
    },
  );

  test.each(bugs)('$id: the report is a member speaking, not a developer', ({ report }) => {
    // No element id, code name, file, risk or scenario id, flag name or version.
    expect(report).not.toMatch(
      /[a-z][A-Z]|--|\.tsx?|R-\d\d|[A-Z]+-\d{3}|\b(overlay|idempotency|flag|v1|v2|snapshot|socket|aria|DOM)\b/,
    );
  });
});
