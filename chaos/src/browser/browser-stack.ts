/**
 * The browser stack for the browser experiments: vite preview of the built
 * tv-web with its proxy targets on Toxiproxy (live-sim 6000, vote 6100), and
 * one Chrome. Started once per run by the global setup (global-setup.ts),
 * outside Jest's sandbox. It imports tv-web's preview module by relative path,
 * not through the @matchday/tv-web-e2e alias: Jest loads a global setup with
 * Node's own resolution, which ignores moduleNameMapper.
 */
import type { Browser } from 'puppeteer';
import { launchBrowser, startPreview } from '../../../tv-web/e2e/harness/preview';
import type { Preview } from '../../../tv-web/e2e/harness/preview';
import type { StackEndpoints } from '../stack/stack';

/** Where the global setup leaves the session environment for the tests. */
export const BROWSER_ENV_KEY = 'CHAOS_BROWSER_ENV';

/** What a session needs (tv-web's SessionEnv, without a network switch). */
export interface BrowserEnv {
  previewUrl: string;
  browserWSEndpoint: string;
  /** Control calls go straight to the services, never through a toxic. */
  liveSimUrl: string;
  voteUrl: string;
}

export interface BrowserStack {
  env: BrowserEnv;
  close(): Promise<void>;
}

export async function startBrowserStack(stack: StackEndpoints): Promise<BrowserStack> {
  let preview: Preview | undefined;
  let browser: Browser | undefined;
  try {
    preview = await startPreview({ liveSimTarget: stack.liveProxy, voteTarget: stack.voteProxy });
    browser = await launchBrowser();
  } catch (error) {
    await browser?.close().catch(() => undefined);
    await preview?.close().catch(() => undefined);
    throw error;
  }
  const opened = { preview, browser };
  return {
    env: {
      previewUrl: opened.preview.url,
      browserWSEndpoint: opened.browser.wsEndpoint(),
      liveSimUrl: stack.liveSimDirect,
      voteUrl: stack.voteDirect,
    },
    async close() {
      await opened.browser.close().catch(() => undefined);
      await opened.preview.close().catch(() => undefined);
    },
  };
}
