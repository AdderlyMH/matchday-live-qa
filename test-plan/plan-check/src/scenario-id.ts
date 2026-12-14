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

/**
 * The arrival-order variant of a test for a scenario with `order: both`:
 * web titles end with " [a]" / " [b]", Android and iOS method names with
 * "__a" / "__b". null when the name has no variant suffix.
 */
export function variantOf(testName: string, platform: Platform): 'a' | 'b' | null {
  const suffix = platform === 'tv-web' ? / \[(a|b)\]$/ : /__(a|b)$/;
  const match = suffix.exec(testName);
  return match ? (match[1] as 'a' | 'b') : null;
}
