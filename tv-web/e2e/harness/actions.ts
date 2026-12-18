/**
 * Hooks that run before a member action the DOM helpers perform (a key
 * press), keyed by page. The parity trace (parity.ts) registers one to close
 * the current step before the key goes in; without one, nothing changes.
 */
import type { Page } from 'puppeteer';

export type BeforeAction = (label: string) => Promise<void>;

const hooks = new WeakMap<Page, BeforeAction>();

export function onBeforeAction(page: Page, hook: BeforeAction | null): void {
  if (hook) hooks.set(page, hook);
  else hooks.delete(page);
}

export async function beforeAction(page: Page, label: string): Promise<void> {
  await hooks.get(page)?.(label);
}
