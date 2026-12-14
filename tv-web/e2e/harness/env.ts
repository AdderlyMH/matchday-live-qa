/**
 * What global setup hands to the tests. Global setup runs in Jest's main
 * process and tests may run elsewhere, so it travels as one JSON environment
 * variable, set before any test starts.
 */
import path from 'node:path';

export const ENV_KEY = 'MATCHDAY_E2E';

export const LIVE_SIM_URL = 'http://127.0.0.1:4000';
export const VOTE_URL = 'http://127.0.0.1:4100';

export const TV_WEB_DIR = path.resolve(__dirname, '..', '..');
export const REPO_ROOT = path.resolve(TV_WEB_DIR, '..');
export const ARTIFACTS_DIR = path.join(REPO_ROOT, 'reports', 'e2e');

/** Bounds a hang; it is never a wait in itself (every wait is on a condition). */
export const WAIT_MS = 20_000;

export interface HarnessEnv {
  /** vite preview of the built tv-web, proxying to the two switchable proxies. */
  previewUrl: string;
  /** Puppeteer browser started by global setup. */
  browserWSEndpoint: string;
  /** HTTP control of the network switch. */
  netControlUrl: string;
  /** The services themselves (control APIs), not behind the proxies. */
  liveSimUrl: string;
  voteUrl: string;
}

export function readHarnessEnv(): HarnessEnv {
  const raw = process.env[ENV_KEY];
  if (!raw)
    throw new Error(
      `${ENV_KEY} is not set: run the suite with npm run e2e (its global setup sets it)`,
    );
  return JSON.parse(raw) as HarnessEnv;
}
