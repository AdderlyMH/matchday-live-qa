/**
 * Jest global setup for the e2e suite (runs once, in Jest's main process):
 * 1. live-sim and vote-service must answer /health (the Docker Compose stack);
 * 2. two switchable TCP proxies in front of them, and the network switch;
 * 3. vite preview of the built tv-web, proxying /live-sim and /vote to the proxies;
 * 4. one Puppeteer browser (each test opens its own isolated context).
 * Everything is stopped in global teardown, or here if a step fails.
 */
import { existsSync } from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { ENV_KEY, LIVE_SIM_URL, TV_WEB_DIR, VOTE_URL } from './env';
import type { HarnessEnv } from './env';
import { startNetControl } from './net-control';
import { SwitchableProxy } from './tcp-proxy';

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

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export default async function globalSetup(): Promise<void> {
  await assertHealthy('live-sim', LIVE_SIM_URL);
  await assertHealthy('vote-service', VOTE_URL);
  if (!existsSync(path.join(TV_WEB_DIR, 'dist', 'index.html'))) {
    throw new Error(
      'tv-web is not built (no tv-web/dist). Run: npm run build --workspace @matchday/tv-web',
    );
  }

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

    // vite.config.mts reads these when it loads: the preview proxy targets.
    process.env.LIVE_SIM_URL = `http://127.0.0.1:${livePort}`;
    process.env.VOTE_URL = `http://127.0.0.1:${votePort}`;
    const { preview } = await import('vite');
    const port = await freePort();
    const server = await preview({
      root: TV_WEB_DIR,
      configFile: path.join(TV_WEB_DIR, 'vite.config.mts'),
      logLevel: 'warn',
      preview: { host: '127.0.0.1', port, strictPort: true, open: false },
    });
    closers.push(() => server.close());

    const puppeteer = (await import('puppeteer')).default;
    const browser = await puppeteer.launch({
      headless: process.env.HEADED !== '1',
      // Ubuntu runners restrict unprivileged user namespaces; locally the sandbox stays on.
      args: process.env.CI ? ['--no-sandbox'] : [],
      defaultViewport: null,
    });
    closers.push(() => browser.close());

    const env: HarnessEnv = {
      previewUrl: `http://127.0.0.1:${port}`,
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
