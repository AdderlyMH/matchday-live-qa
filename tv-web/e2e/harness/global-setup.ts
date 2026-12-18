/**
 * Jest global setup for the e2e suite (runs once, in Jest's main process):
 * 1. live-sim and vote-service must answer /health (the Docker Compose stack);
 * 2. two switchable TCP proxies in front of them, and the network switch;
 * 3. vite preview of the built tv-web, proxying /live-sim and /vote to the proxies;
 * 4. one Puppeteer browser (each test opens its own isolated context).
 * Everything is stopped in global teardown, or here if a step fails.
 */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { ENV_KEY, LIVE_SIM_URL, REPO_ROOT, VOTE_URL } from './env';
import type { HarnessEnv } from './env';
import { launchBrowser, startPreview } from './preview';
import { startNetControl, SwitchableProxy } from '@matchday/net-switch';

export interface HarnessHandles {
  close: () => Promise<void>;
}

declare global {
  var __MATCHDAY_E2E__: HarnessHandles | undefined;
}

async function assertHealthy(name: string, base: string): Promise<void> {
  try {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) });
    if (response.ok) return;
    throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    throw new Error(
      `${name} does not answer ${base}/health (${(error as Error).message}).\n` +
        'Start the stack first, from the repo root:  npm run compose:up',
      { cause: error },
    );
  }
}

export default async function globalSetup(): Promise<void> {
  await assertHealthy('live-sim', LIVE_SIM_URL);
  await assertHealthy('vote-service', VOTE_URL);
  // Parity traces of an earlier run must never be paired with this run's (npm run parity).
  rmSync(path.join(REPO_ROOT, 'reports', 'parity', 'tv-web'), { recursive: true, force: true });

  const closers: (() => Promise<void>)[] = [];
  const close = async () => {
    for (const closer of closers.reverse()) await closer().catch(() => undefined);
  };
  try {
    const liveProxy = new SwitchableProxy('live-sim', { host: '127.0.0.1', port: 4000 });
    const voteProxy = new SwitchableProxy('vote-service', { host: '127.0.0.1', port: 4100 });
    const livePort = await liveProxy.start();
    closers.push(() => liveProxy.close());
    const votePort = await voteProxy.start();
    closers.push(() => voteProxy.close());
    const control = await startNetControl([liveProxy, voteProxy]);
    closers.push(control.close);

    // The preview proxies /live-sim and /vote to the switchable proxies.
    const preview = await startPreview({
      liveSimTarget: `http://127.0.0.1:${livePort}`,
      voteTarget: `http://127.0.0.1:${votePort}`,
    });
    closers.push(() => preview.close());

    const browser = await launchBrowser();
    closers.push(() => browser.close());

    const env: HarnessEnv = {
      previewUrl: preview.url,
      browserWSEndpoint: browser.wsEndpoint(),
      netControlUrl: control.url,
      liveSimUrl: LIVE_SIM_URL,
      voteUrl: VOTE_URL,
    };
    process.env[ENV_KEY] = JSON.stringify(env);
    globalThis.__MATCHDAY_E2E__ = { close };
  } catch (error) {
    await close();
    throw error;
  }
}
