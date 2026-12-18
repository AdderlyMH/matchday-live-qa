/**
 * Keeps toxics from leaking between experiments and between runs.
 *
 * - `assertCleanProxies` runs before anything else: the expected proxies must
 *   exist, point at the right service, be enabled and carry no toxic. A toxic
 *   left by an earlier (crashed) run would silently change every result, so the
 *   run refuses to start and says how to clear it.
 * - `ToxicScope` adds toxics and removes every one it added in `cleanup()`,
 *   which `withToxics` calls in `finally`; cleanup then checks the proxies are
 *   clean again.
 */
import { ToxiproxyError } from './client';
import type { ProxyConfig, ProxyState, ToxicSpec, ToxicState, ToxiproxyClient } from './client';

/** How to clear leftovers by hand; repeated in chaos/README.md. */
export const CLEAR_HINT =
  'Clear them with `npm run chaos:clear` (POST /reset on the Toxiproxy API: removes every toxic and re-enables every proxy), or restart the stack with `npm run chaos:down` and `npm run chaos:up`.';

export class ToxicGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToxicGuardError';
  }
}

/** What is wrong with the proxies, one line each; empty when they are clean. */
export function proxyProblems(
  proxies: Record<string, ProxyState>,
  expected: readonly ProxyConfig[],
): string[] {
  const problems: string[] = [];
  for (const want of expected) {
    const have = proxies[want.name];
    if (!have) {
      problems.push(`proxy ${want.name} is missing`);
      continue;
    }
    if (have.upstream !== want.upstream) {
      problems.push(`proxy ${want.name} points at ${have.upstream}, not ${want.upstream}`);
    }
    if (!have.enabled) problems.push(`proxy ${want.name} is disabled`);
  }
  for (const proxy of Object.values(proxies)) {
    for (const toxic of proxy.toxics)
      problems.push(`toxic left on ${proxy.name}: ${describe(toxic)}`);
  }
  return problems;
}

export function describe(toxic: ToxicState | ToxicSpec): string {
  const attributes = Object.entries(toxic.attributes)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(' ');
  return `${toxic.name} (${toxic.type} ${toxic.stream}${attributes ? ` ${attributes}` : ''})`;
}

/**
 * Throws unless every expected proxy exists, points where it should, is
 * enabled, and no proxy has a toxic.
 */
export async function assertCleanProxies(
  client: ToxiproxyClient,
  expected: readonly ProxyConfig[],
): Promise<void> {
  const problems = proxyProblems(await client.proxies(), expected);
  if (problems.length === 0) return;
  const leftovers = problems.some((p) => p.startsWith('toxic left'));
  throw new ToxicGuardError(
    [
      `Toxiproxy at ${client.url} is not clean, so the experiments will not start:`,
      ...problems.map((p) => `  - ${p}`),
      leftovers
        ? CLEAR_HINT
        : 'Recreate the proxies: `npm run chaos:down`, then `npm run chaos:up`.',
    ].join('\n'),
  );
}

/** Adds toxics (and takes proxies down) and undoes exactly that again. */
export class ToxicScope {
  private readonly added: { proxy: string; name: string }[] = [];
  private readonly disabled = new Set<string>();

  constructor(private readonly client: ToxiproxyClient) {}

  /** Toxics this scope added and has not removed, oldest first. */
  get active(): readonly { proxy: string; name: string }[] {
    return [...this.added];
  }

  async add(proxy: string, toxic: ToxicSpec): Promise<ToxicState> {
    const state = await this.client.addToxic(proxy, toxic);
    this.added.push({ proxy, name: toxic.name });
    return state;
  }

  /**
   * Takes a proxy down (Toxiproxy's "down": every connection through it is
   * closed and new ones are refused), like a member cut off from the network.
   */
  async disableProxy(proxy: string): Promise<void> {
    this.disabled.add(proxy);
    await this.client.setEnabled(proxy, false);
  }

  /** Brings a proxy this scope took down back up. */
  async enableProxy(proxy: string): Promise<void> {
    if (!this.disabled.has(proxy))
      throw new ToxicGuardError(`proxy ${proxy} was not taken down here`);
    await this.client.setEnabled(proxy, true);
    this.disabled.delete(proxy);
  }

  async remove(proxy: string, name: string): Promise<void> {
    const index = this.added.findIndex((t) => t.proxy === proxy && t.name === name);
    if (index < 0) throw new ToxicGuardError(`toxic ${name} on ${proxy} was not added here`);
    await this.client.removeToxic(proxy, name);
    this.added.splice(index, 1);
  }

  /**
   * Removes every toxic this scope still holds (one already gone is fine) and
   * brings back up every proxy it took down, then checks that no toxic is left
   * on any proxy it touched and that those proxies are enabled.
   */
  async cleanup(): Promise<void> {
    const touched = new Set([...this.added.map((t) => t.proxy), ...this.disabled]);
    const failures: string[] = [];
    for (const proxy of [...this.disabled]) {
      try {
        await this.client.setEnabled(proxy, true);
      } catch (error) {
        failures.push(`${proxy} could not be enabled: ${String(error)}`);
      }
    }
    this.disabled.clear();
    for (const { proxy, name } of [...this.added].reverse()) {
      try {
        await this.client.removeToxic(proxy, name);
      } catch (error) {
        if (!(error instanceof ToxiproxyError && error.status === 404)) {
          failures.push(`${proxy}/${name}: ${String(error)}`);
        }
      }
    }
    this.added.length = 0;
    for (const proxy of touched) {
      const state = await this.client.proxy(proxy);
      const left = state.toxics.map(describe);
      if (left.length > 0) failures.push(`still on ${proxy}: ${left.join(', ')}`);
      if (!state.enabled) failures.push(`proxy ${proxy} is still disabled`);
    }
    if (failures.length > 0) {
      throw new ToxicGuardError(
        `Toxic cleanup failed:\n  - ${failures.join('\n  - ')}\n${CLEAR_HINT}`,
      );
    }
  }
}

/**
 * Runs `body` with a fresh scope and always cleans it up. If both the body and
 * the cleanup fail, both errors are reported (the body's first).
 */
export async function withToxics<T>(
  client: ToxiproxyClient,
  body: (scope: ToxicScope) => Promise<T>,
): Promise<T> {
  const scope = new ToxicScope(client);
  let result: T;
  try {
    result = await body(scope);
  } catch (error) {
    try {
      await scope.cleanup();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'the experiment and its toxic cleanup failed',
        { cause: cleanupError },
      );
    }
    throw error;
  }
  await scope.cleanup();
  return result;
}
