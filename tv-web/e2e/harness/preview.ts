/**
 * The two pieces of the e2e stack that do not depend on how the member's
 * network is faked: vite preview of the built tv-web with its proxy targets as
 * parameters, and the Puppeteer browser. The e2e suite points the preview at
 * tools/net-switch's proxies (global-setup.ts); the chaos experiments point it
 * at Toxiproxy (chaos/src/browser, docs/adr/0014-chaos-toxiproxy.md).
 */
import { existsSync } from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Browser } from 'puppeteer';
import { TV_WEB_DIR } from './env';

export interface PreviewOptions {
  /** Where /live-sim/* goes (http://host:port), prefix stripped, WebSockets included. */
  liveSimTarget: string;
  /** Where /vote/* goes. */
  voteTarget: string;
  /** Default: a free port on 127.0.0.1. */
  port?: number;
}

export interface Preview {
  url: string;
  close(): Promise<void>;
}

export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * The environment vite.config.mts reads when it loads (the preview's proxy
 * targets). Pure, so it is unit-tested without starting anything.
 */
export function previewProxyEnv(options: Pick<PreviewOptions, 'liveSimTarget' | 'voteTarget'>): {
  LIVE_SIM_URL: string;
  VOTE_URL: string;
} {
  for (const [name, url] of Object.entries(options)) {
    if (!/^https?:\/\/[^/]+$/.test(url)) {
      throw new Error(`${name} must be an http(s) origin without a path, got ${url}`);
    }
  }
  return { LIVE_SIM_URL: options.liveSimTarget, VOTE_URL: options.voteTarget };
}

/** Starts `vite preview` of tv-web/dist, proxying to the given targets. */
export async function startPreview(options: PreviewOptions): Promise<Preview> {
  if (!existsSync(path.join(TV_WEB_DIR, 'dist', 'index.html'))) {
    throw new Error(
      'tv-web is not built (no tv-web/dist). Run: npm run build --workspace @matchday/tv-web',
    );
  }
  // vite.config.mts reads the targets from the environment when it loads.
  Object.assign(process.env, previewProxyEnv(options));
  const { preview } = await import('vite');
  const port = options.port ?? (await freePort());
  const server = await preview({
    root: TV_WEB_DIR,
    configFile: path.join(TV_WEB_DIR, 'vite.config.mts'),
    logLevel: 'warn',
    preview: { host: '127.0.0.1', port, strictPort: true, open: false },
  });
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/** Launches Chrome for Puppeteer: headless unless HEADED=1; no sandbox on CI (Ubuntu runners). */
export async function launchBrowser(): Promise<Browser> {
  const puppeteer = (await import('puppeteer')).default;
  return puppeteer.launch({
    headless: process.env.HEADED !== '1',
    // Ubuntu runners restrict unprivileged user namespaces; locally the sandbox stays on.
    args: process.env.CI ? ['--no-sandbox'] : [],
    defaultViewport: null,
  });
}
