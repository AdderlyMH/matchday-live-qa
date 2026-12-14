/**
 * The network switch: a small HTTP server (in the Jest main process, next to
 * the proxies) and the client tests use to put both proxies DOWN and UP.
 * HTTP keeps it working whether Jest runs tests in band or in a worker.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProxyState, SwitchableProxy } from './tcp-proxy';

export async function startNetControl(
  proxies: readonly SwitchableProxy[],
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'POST' && req.url === '/down') proxies.forEach((p) => p.down());
    else if (req.method === 'POST' && req.url === '/up') proxies.forEach((p) => p.up());
    else if (!(req.method === 'GET' && req.url === '/state'))
      return send(404, { error: 'not found' });
    send(
      200,
      proxies.map((p) => p.state()),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** What a test holds to cut and restore the member's network (both proxies). */
export interface NetSwitch {
  down(): Promise<ProxyState[]>;
  up(): Promise<ProxyState[]>;
  state(): Promise<ProxyState[]>;
}

export function netSwitch(controlUrl: string): NetSwitch {
  const call = async (method: 'GET' | 'POST', path: string) => {
    const response = await fetch(`${controlUrl}${path}`, { method });
    if (!response.ok) throw new Error(`network switch ${method} ${path}: ${response.status}`);
    return (await response.json()) as ProxyState[];
  };
  return {
    down: () => call('POST', '/down'),
    up: () => call('POST', '/up'),
    state: () => call('GET', '/state'),
  };
}
