/**
 * The network switch: a small HTTP server next to the proxies, and the client
 * tests use to put every proxy DOWN and UP. HTTP keeps it reachable from a Jest
 * worker (tv-web) and from an Android emulator (through 10.0.2.2).
 *
 * GET /state, POST /down, POST /up: each answers the state of every proxy.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProxyState, SwitchableProxy } from './proxy';

export async function startNetControl(
  proxies: readonly SwitchableProxy[],
  port = 0,
  host = '127.0.0.1',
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
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const bound = (server.address() as AddressInfo).port;
  return {
    url: `http://${host}:${bound}`,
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
