/**
 * The contract version rule (contracts/VERSIONING.md): one version for all
 * contracts, in contracts/CONTRACT_VERSION. A breaking change (or one that
 * needs a consumer check) needs a major bump, a compatible change at least a
 * minor bump, and every bump needs its own section in contracts/CHANGELOG.md.
 */
import type { Classification } from './diff';

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

export type Bump = 'none' | 'patch' | 'minor' | 'major';

const ORDER: Record<Bump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

export function parseVersion(text: string): Version {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (!match)
    throw new Error(
      `CONTRACT_VERSION must be MAJOR.MINOR.PATCH, got ${JSON.stringify(text.trim())}`,
    );
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function formatVersion(v: Version): string {
  return `${v.major}.${v.minor}.${v.patch}`;
}

/** How `head` moved from `base`; `downgrade` if it went back. */
export function bumpBetween(base: Version, head: Version): Bump | 'downgrade' {
  if (head.major !== base.major) return head.major > base.major ? 'major' : 'downgrade';
  if (head.minor !== base.minor) return head.minor > base.minor ? 'minor' : 'downgrade';
  if (head.patch !== base.patch) return head.patch > base.patch ? 'patch' : 'downgrade';
  return 'none';
}

/** The smallest bump the changes need. */
export function requiredBump(classifications: readonly Classification[]): Bump {
  if (classifications.some((c) => c === 'breaking' || c === 'needs-consumer-check')) return 'major';
  if (classifications.length > 0) return 'minor';
  return 'none';
}

export function isEnough(actual: Bump, required: Bump): boolean {
  return ORDER[actual] >= ORDER[required];
}

/**
 * The body of `## <version>` in the changelog (up to the next `## `), trimmed;
 * undefined if there is no such section.
 */
export function changelogEntry(changelog: string, version: Version): string | undefined {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const heading = new RegExp(`^## \\[?${formatVersion(version).replace(/\./g, '\\.')}\\]?(\\s|$)`);
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

export interface VersionVerdict {
  ok: boolean;
  required: Bump;
  actual: Bump | 'downgrade';
  messages: string[];
}

/** Checks the head version and changelog against the changes since the base. */
export function checkVersion(options: {
  base: Version | undefined;
  head: Version;
  classifications: readonly Classification[];
  changelog: string;
}): VersionVerdict {
  const { base, head, classifications, changelog } = options;
  const messages: string[] = [];
  const entry = changelogEntry(changelog, head);

  if (base === undefined) {
    // Initial version: there is nothing to be compatible with.
    const ok = entry !== undefined && entry.length > 0;
    if (!ok)
      messages.push(
        `contracts/CHANGELOG.md needs a "## ${formatVersion(head)}" section saying what this first version holds.`,
      );
    return { ok, required: 'none', actual: 'none', messages };
  }

  const required = requiredBump(classifications);
  const actual = bumpBetween(base, head);
  if (actual === 'downgrade') {
    messages.push(
      `CONTRACT_VERSION went back from ${formatVersion(base)} to ${formatVersion(head)}.`,
    );
    return { ok: false, required, actual, messages };
  }
  let ok = isEnough(actual, required);
  if (!ok) {
    messages.push(
      `these changes need a ${required} bump of CONTRACT_VERSION (now ${formatVersion(head)}, base ${formatVersion(base)}), ` +
        `plus a "## <new version>" section in contracts/CHANGELOG.md saying why.`,
    );
  }
  if (actual !== 'none' && (entry === undefined || entry.length === 0)) {
    ok = false;
    messages.push(
      `contracts/CHANGELOG.md has no "## ${formatVersion(head)}" section saying why the version changed.`,
    );
  }
  return { ok, required, actual, messages };
}
