/** Stops the browser, vite preview, the network switch and the proxies (also after failures). */
import './global-setup';

export default async function globalTeardown(): Promise<void> {
  await globalThis.__MATCHDAY_E2E__?.close();
  globalThis.__MATCHDAY_E2E__ = undefined;
}
