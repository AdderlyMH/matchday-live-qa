import type { Platform } from './types';

/**
 * test-plan/FORMAT.md: the first match of ([A-Z]{2,6})[-_](\d{3}) in the test
 * name that is not preceded by a letter or digit, normalised to <PREFIX>-<NNN>.
 */
const SCENARIO_ID = /(?<![A-Za-z0-9])([A-Z]{2,6})[-_](\d{3})/;

export function extractScenarioId(testName: string): string | null {
  const match = SCENARIO_ID.exec(testName);
  return match ? `${match[1]}-${match[2]}` : null;
}

/** A web parity run ends with " [<flag>]", the flag a dotted name (so never " [a]" or " [b]"). */
const WEB_PARITY_SUFFIX = / \[([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\]$/;

/** The suffix a parity run with `flag` on carries on `platform` (FORMAT.md, "Parity runs"). */
export function paritySuffix(flag: string, platform: Platform): string {
  return platform === 'tv-web' ? ` [${flag}]` : `__${flag.replace(/\./g, '_')}`;
}

/**
 * The migration parity run a test name stands for: the flag it runs with, on
 * (null for a default run), and the name without the suffix. Web names carry
 * any dotted flag (an unlisted one is reported by plan-check); Android and
 * iOS names are matched against `flags`, the scenario's parity_flags, because
 * "__overlay_v2" cannot be turned back into a dotted name.
 */
export function parityRunOf(
  testName: string,
  platform: Platform,
  flags: readonly string[],
): { flag: string | null; base: string } {
  if (platform === 'tv-web') {
    const match = WEB_PARITY_SUFFIX.exec(testName);
    if (match) return { flag: match[1]!, base: testName.slice(0, match.index) };
    return { flag: null, base: testName };
  }
  for (const flag of flags) {
    const suffix = paritySuffix(flag, platform);
    if (testName.endsWith(suffix)) return { flag, base: testName.slice(0, -suffix.length) };
  }
  return { flag: null, base: testName };
}

/**
 * The arrival-order variant of a test for a scenario with `order: both`:
 * web titles end with " [a]" / " [b]", Android and iOS method names with
 * "__a" / "__b", before any parity suffix. null when the name has no variant
 * suffix.
 */
export function variantOf(
  testName: string,
  platform: Platform,
  parityFlags: readonly string[] = [],
): 'a' | 'b' | null {
  const { base } = parityRunOf(testName, platform, parityFlags);
  const suffix = platform === 'tv-web' ? / \[(a|b)\]$/ : /__(a|b)$/;
  const match = suffix.exec(base);
  return match ? (match[1] as 'a' | 'b') : null;
}
