/**
 * DOM helpers over shared element ids (test-plan/element-ids.md). Every wait
 * is on a condition; WAIT_MS only bounds a hang.
 */
import type { ElementHandle, Page } from 'puppeteer';
import { beforeAction } from './actions';
import { WAIT_MS } from './env';
import type { RecorderLog } from './recorder';

export const sel = (id: string) => `[data-testid="${id}"]`;

export function byTestId(page: Page, id: string): Promise<ElementHandle | null> {
  return page.$(sel(id));
}

export function countTestId(page: Page, id: string): Promise<number> {
  return page.$$eval(sel(id), (els) => els.length);
}

/** textContent of the element, or null if it is not there. */
export function textOf(page: Page, id: string): Promise<string | null> {
  return page.evaluate((s) => document.querySelector(s)?.textContent ?? null, sel(id));
}

/** Present, laid out with a non-empty box, and not hidden by CSS. */
export function isVisible(page: Page, id: string): Promise<boolean> {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return (
      box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    );
  }, sel(id));
}

/** data-testid of document.activeElement (its tag name if it has none, null if nothing). */
export function focusedTestId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    return el.getAttribute('data-testid') ?? el.tagName.toLowerCase();
  });
}

export type RemoteKey =
  'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Enter' | 'Escape' | 'Backspace';

/**
 * A real keyboard event (CDP Input.dispatchKeyEvent), then the next painted frame.
 * A parity trace closes its current step first (actions.ts).
 */
export async function press(page: Page, key: RemoteKey): Promise<void> {
  await beforeAction(page, `press ${key}`);
  await page.keyboard.press(key);
  await nextFrame(page);
}

/** Resolves after the page paints its next frame: React has committed what the last input caused. */
export async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

export async function waitForTestId(page: Page, id: string): Promise<void> {
  await page.waitForSelector(sel(id), { timeout: WAIT_MS });
}

export async function waitForGone(page: Page, id: string): Promise<void> {
  await page.waitForFunction(
    (s) => document.querySelector(s) === null,
    { timeout: WAIT_MS },
    sel(id),
  );
}

/** Waits until the element's text equals `text` (or matches a RegExp source). */
export async function waitForText(page: Page, id: string, text: string | RegExp): Promise<void> {
  const pattern = typeof text === 'string' ? null : text.source;
  const exact = typeof text === 'string' ? text : null;
  await page.waitForFunction(
    (s, e, p) => {
      const value = document.querySelector(s)?.textContent;
      if (value === undefined || value === null) return false;
      return e !== null ? value === e : new RegExp(p!).test(value);
    },
    { timeout: WAIT_MS },
    sel(id),
    exact,
    pattern,
  );
}

export async function waitForFocus(page: Page, id: string): Promise<void> {
  await page.waitForFunction(
    (wanted) => document.activeElement?.getAttribute('data-testid') === wanted,
    { timeout: WAIT_MS },
    id,
  );
}

/** Feed item ids in DOM order (newest first), without the feed-item-- prefix. */
export function feedIds(page: Page): Promise<string[]> {
  return page.$$eval('[data-testid^="feed-item--"]', (els) =>
    els.map((el) => (el.getAttribute('data-testid') ?? '').replace(/^feed-item--/, '')),
  );
}

export async function recorderLog(page: Page): Promise<RecorderLog> {
  return page.evaluate(() => (window as unknown as { __e2e: RecorderLog }).__e2e);
}
