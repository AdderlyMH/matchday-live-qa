/** Stops the browser and the preview the browser experiments' global setup started. */
import './global-setup';

export default async function globalTeardown(): Promise<void> {
  await globalThis.__CHAOS_BROWSER__?.close();
  globalThis.__CHAOS_BROWSER__ = undefined;
}
