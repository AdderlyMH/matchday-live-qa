/**
 * axe in a real browser (AXE-001): layout and computed colours exist here, so
 * colour contrast and scrolling are checked, unlike axe in jsdom.
 */
import { AxePuppeteer } from '@axe-core/puppeteer';
import type { Page } from 'puppeteer';
import type { AxeViolation } from './axe-format';

export { formatAxeViolations } from './axe-format';
export type { AxeViolation } from './axe-format';

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa'];

export async function runAxe(page: Page): Promise<AxeViolation[]> {
  const results = await new AxePuppeteer(page)
    .withTags(AXE_TAGS)
    .options({ rules: { 'color-contrast': { enabled: true } } })
    .analyze();
  return results.violations;
}
