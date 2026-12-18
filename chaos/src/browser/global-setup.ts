/**
 * Jest global setup for the browser experiments (jest.browser.config.js): runs
 * once, in Jest's main process, outside the test sandbox. vite preview must
 * start here: Vite's bundler rejects plugin objects created in Jest's VM
 * realm, which is also why tv-web's e2e suite starts it in its global setup.
 * Starts the preview (proxying to Toxiproxy) and one Chrome, and hands the
 * session environment to the tests in BROWSER_ENV_KEY.
 */
import { endpoints } from '../stack/stack';
import { BROWSER_ENV_KEY, startBrowserStack } from './browser-stack';
import type { BrowserStack } from './browser-stack';

declare global {
  var __CHAOS_BROWSER__: BrowserStack | undefined;
}

export default async function globalSetup(): Promise<void> {
  const stack = await startBrowserStack(endpoints());
  globalThis.__CHAOS_BROWSER__ = stack;
  process.env[BROWSER_ENV_KEY] = JSON.stringify(stack.env);
}
