/**
 * A small typed client for Toxiproxy's HTTP API (v2.x), on Node's fetch.
 *
 * Why our own: the official clients are Go and Ruby; the Node client listed in
 * Toxiproxy's README is a community package, and the API is a handful of JSON
 * endpoints. Owning ~150 lines costs less than a dependency (ADR 0014).
 * API reference: https://github.com/Shopify/toxiproxy#http-api
 */

export type Stream = 'upstream' | 'downstream';

/** The toxics the experiments use, with their attributes (Toxiproxy README, "Toxics"). */
export type ToxicKind =
  /** Delays data by `latency` ms, ± `jitter` ms. */
  | { type: 'latency'; attributes: { latency: number; jitter?: number } }
  /** Limits each connection to `rate` KB/s. */
  | { type: 'bandwidth'; attributes: { rate: number } }
  /** Delays the socket close by `delay` ms. */
  | { type: 'slow_close'; attributes: { delay: number } }
  /** Drops all data; closes after `timeout` ms (0: never, until the toxic is removed). */
  | { type: 'timeout'; attributes: { timeout: number } }
  /** On the first data after it is added (or `timeout` ms after), resets the connection (TCP RST). */
  | { type: 'reset_peer'; attributes: { timeout: number } }
  /** Closes the connection once `bytes` bytes have passed, cutting the chunk that crosses the limit. */
  | { type: 'limit_data'; attributes: { bytes: number } }
  /** Cuts data into pieces of `average_size` ± `size_variation` bytes, `delay` µs apart. */
  | {
      type: 'slicer';
      attributes: { average_size: number; size_variation?: number; delay?: number };
    };

export type ToxicType = ToxicKind['type'];

/** A toxic to add: its kind plus a name (unique on the proxy) and a stream. */
export type ToxicSpec = ToxicKind & {
  name: string;
  /** `downstream` (server to client) or `upstream` (client to server). */
  stream: Stream;
  /** 0..1, the share of connections it applies to. Default 1. */
  toxicity?: number;
};

/** A toxic as Toxiproxy reports it. */
export interface ToxicState {
  name: string;
  type: string;
  stream: Stream;
  toxicity: number;
  attributes: Record<string, number>;
}

export interface ProxyConfig {
  name: string;
  /** host:port inside the Toxiproxy container. */
  listen: string;
  /** host:port of the real service. */
  upstream: string;
  enabled?: boolean;
}

export interface ProxyState {
  name: string;
  listen: string;
  upstream: string;
  enabled: boolean;
  toxics: ToxicState[];
}

/** A non-2xx answer from the Toxiproxy API. */
export class ToxiproxyError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`Toxiproxy ${method} ${path}: ${status} ${body}`.trim());
    this.name = 'ToxiproxyError';
  }
}

export interface ToxiproxyClientOptions {
  /** Per request; Toxiproxy answers in milliseconds, so a slow answer is an infra problem. */
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

export class ToxiproxyClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, options: ToxiproxyClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.fetchImpl = options.fetch ?? fetch;
  }

  get url(): string {
    return this.baseUrl;
  }

  /** The server's version, for example `2.13.0`. */
  async version(): Promise<string> {
    const body = await this.request<{ version: string } | string>('GET', '/version');
    return typeof body === 'string' ? body.trim() : body.version;
  }

  /** Every proxy with its active toxics, by name. */
  async proxies(): Promise<Record<string, ProxyState>> {
    const body = await this.request<Record<string, ProxyState>>('GET', '/proxies');
    return Object.fromEntries(
      Object.entries(body).map(([name, proxy]) => [name, normaliseProxy(proxy)]),
    );
  }

  async proxy(name: string): Promise<ProxyState> {
    return normaliseProxy(await this.request<ProxyState>('GET', `/proxies/${enc(name)}`));
  }

  /** Creates or replaces proxies (unchanged ones are left alone, with their toxics). */
  async populate(proxies: ProxyConfig[]): Promise<ProxyState[]> {
    const body = await this.request<{ proxies: ProxyState[] }>('POST', '/populate', proxies);
    return body.proxies.map(normaliseProxy);
  }

  async createProxy(config: ProxyConfig): Promise<ProxyState> {
    return normaliseProxy(await this.request<ProxyState>('POST', '/proxies', config));
  }

  async deleteProxy(name: string): Promise<void> {
    await this.request('DELETE', `/proxies/${enc(name)}`);
  }

  /** Disables (every connection is closed, new ones refused) or re-enables a proxy. */
  async setEnabled(name: string, enabled: boolean): Promise<ProxyState> {
    return normaliseProxy(
      await this.request<ProxyState>('POST', `/proxies/${enc(name)}`, { enabled }),
    );
  }

  async toxics(proxy: string): Promise<ToxicState[]> {
    return this.request<ToxicState[]>('GET', `/proxies/${enc(proxy)}/toxics`);
  }

  async addToxic(proxy: string, toxic: ToxicSpec): Promise<ToxicState> {
    return this.request<ToxicState>('POST', `/proxies/${enc(proxy)}/toxics`, {
      toxicity: 1,
      ...toxic,
    });
  }

  async updateToxic(
    proxy: string,
    name: string,
    attributes: Record<string, number>,
  ): Promise<ToxicState> {
    return this.request<ToxicState>('POST', `/proxies/${enc(proxy)}/toxics/${enc(name)}`, {
      attributes,
    });
  }

  async removeToxic(proxy: string, name: string): Promise<void> {
    await this.request('DELETE', `/proxies/${enc(proxy)}/toxics/${enc(name)}`);
  }

  /** Re-enables every proxy and removes every toxic. */
  async reset(): Promise<void> {
    await this.request('POST', '/reset');
  }

  private async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) throw new ToxiproxyError(method, path, response.status, text);
    if (text.trim() === '') return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }
}

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

/** Keeps the documented fields only (2.13 also reports an internal `Logger`). */
function normaliseProxy(proxy: ProxyState): ProxyState {
  return {
    name: proxy.name,
    listen: proxy.listen,
    upstream: proxy.upstream,
    enabled: proxy.enabled,
    toxics: proxy.toxics ?? [],
  };
}
