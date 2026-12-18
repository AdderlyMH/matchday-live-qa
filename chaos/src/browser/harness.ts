/**
 * The real tv-web in Chrome behind Toxiproxy (phase 6B). Everything browser
 * side comes from tv-web's e2e harness through its entry point
 * (tv-web/e2e/harness/index.ts): vite preview with its proxy targets as
 * parameters, the session setup, the recorder invariants I1-I4, the DOM and
 * vote helpers and the failure artifacts. What is chaos's own:
 *
 * - the preview's targets are the Toxiproxy ports (live-sim 6000, vote 6100),
 *   the control calls go straight to the services (:4000, :4100), as in 6A;
 * - no network switch: faults come from Toxiproxy toxics, through the same
 *   guard and cleanup as the protocol experiments;
 * - an optional device clock skew, installed before tv-web's first script;
 * - failure artifacts go to chaos/reports/browser/<test title>/, with the
 *   chaos Compose project's logs.
 */
import path from 'node:path';
import {
  closeOwned,
  dumpArtifacts,
  expectNoInvariantViolations,
  newOwned,
  openSession,
} from '@matchday/tv-web-e2e';
import type { Owned, Session, SessionEnv, SessionOptions } from '@matchday/tv-web-e2e';
import type { Page } from 'puppeteer';
import { REPORTS_DIR } from '../harness/experiment';
import { composeArgs } from '../stack/stack';
import { BROWSER_ENV_KEY } from './browser-stack';
import { skewPageClock } from './clock-skew';

export interface BrowserSessionOptions extends SessionOptions {
  /** Device clock offset in ms (+ ahead, - behind); 0 or absent: the real clock. */
  skewMs?: number;
}

export interface BrowserTestContext {
  open(options: BrowserSessionOptions): Promise<Session>;
}

export const BROWSER_REPORTS_DIR = path.join(REPORTS_DIR, 'browser');

/**
 * A browser experiment's test: like the e2e suite's e2eTest, every session's
 * recorder must show no violation at the end; on failure the artifacts are
 * written and the error rethrown; browser contexts are always closed.
 */
export function browserTest(
  title: string,
  stack: () => { env: SessionEnv },
  body: (t: BrowserTestContext) => Promise<void>,
): void {
  test(title, async () => {
    const owned: Owned = newOwned();
    try {
      await body({
        open: ({ skewMs, beforeLoad, ...options }) =>
          openSession(
            {
              ...options,
              beforeLoad: async (page: Page) => {
                if (skewMs) await skewPageClock(page, skewMs);
                await beforeLoad?.(page);
              },
            },
            owned,
            stack().env,
          ),
      });
      for (const session of owned.sessions) await expectNoInvariantViolations(session.page);
    } catch (error) {
      const dir = await dumpArtifacts(
        title,
        error,
        owned.sessions.map((s) => ({
          page: s.page,
          consoleLines: s.consoleLines,
          controlCalls: s.stack.calls(),
        })),
        { dir: BROWSER_REPORTS_DIR, composeArgs: composeArgs() },
      ).catch((e: unknown) => `artifacts failed: ${String(e)}`);
      if (error instanceof Error) error.message = `${error.message}\n\nFailure artifacts: ${dir}`;
      throw error;
    } finally {
      await closeOwned(owned);
    }
  });
}

/**
 * The browser stack the global setup started (src/browser/global-setup.ts):
 * vite preview behind Toxiproxy and one Chrome, shared by every browser
 * experiment in the run. Fails clearly when run outside jest.browser.config.js.
 */
export function browserStackFromEnv(): () => { env: SessionEnv } {
  return () => {
    const raw = process.env[BROWSER_ENV_KEY];
    if (!raw) {
      throw new Error(
        `${BROWSER_ENV_KEY} is not set: run the browser experiments with npm run chaos (jest.browser.config.js starts the browser stack)`,
      );
    }
    return { env: JSON.parse(raw) as SessionEnv };
  };
}
