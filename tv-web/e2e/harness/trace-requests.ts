/**
 * Turns the requests and WebSockets tv-web makes into parity trace entries
 * (test-plan/parity/README.md), the same way in the browser trace and in the
 * component tests:
 *
 * - only the services' paths (/live-sim/..., /vote/...): page assets are not traced;
 * - GET /live-sim/time is left out: it is a periodic poll (every second) whose
 *   count per step depends on wall time, not on the overlay;
 * - only the headers that matter, lowercase; an Idempotency-Key becomes
 *   <key-N>, N counting distinct keys in order of first use, so a retry with
 *   the same key stays <key-1> and a new key shows as <key-2>;
 * - the body is parsed JSON (the raw text if it is not JSON, null if none);
 * - a WebSocket keeps its path and its since and run parameters, with run
 *   written <run> when it is the session's run (run ids differ between runs).
 */
import type { TraceConnection, TraceRequest } from '@matchday/parity';

export const TRACED_HEADERS = ['content-type', 'idempotency-key', 'accept', 'authorization'];
export const UNTRACED = [{ method: 'GET', path: '/live-sim/time' }];

export interface RawRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** The body as sent: a string, or already parsed. */
  body: unknown;
}

const isServicePath = (path: string) => /^\/(live-sim|vote)(\/|$)/.test(path);

function parseBody(body: unknown): unknown {
  if (body === undefined || body === null || body === '') return null;
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

export class RequestTracer {
  private readonly keys = new Map<string, string>();

  /** The trace entry for a request, or null when the trace leaves it out. */
  request(raw: RawRequest): TraceRequest | null {
    const url = new URL(raw.url);
    const method = raw.method.toUpperCase();
    if (!isServicePath(url.pathname)) return null;
    if (UNTRACED.some((u) => u.method === method && u.path === url.pathname)) return null;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw.headers)) {
      const lower = name.toLowerCase();
      if (!TRACED_HEADERS.includes(lower)) continue;
      headers[lower] = lower === 'idempotency-key' ? this.placeholder(value) : value;
    }
    const query = Object.fromEntries(
      [...url.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    return { method, path: url.pathname, query, headers, body: parseBody(raw.body) };
  }

  /** The trace entry for a WebSocket the page opened, or null for one that is not a service's. */
  connection(rawUrl: string, run: number | null): TraceConnection | null {
    const url = new URL(rawUrl);
    if (!isServicePath(url.pathname)) return null;
    const runParam = url.searchParams.get('run');
    return {
      path: url.pathname,
      since: url.searchParams.get('since'),
      run: runParam === null ? null : runParam === String(run) ? '<run>' : '<other-run>',
    };
  }

  private placeholder(key: string): string {
    let value = this.keys.get(key);
    if (value === undefined) {
      value = `<key-${this.keys.size + 1}>`;
      this.keys.set(key, value);
    }
    return value;
  }
}

/** A canonical order for the requests of one step: by method, path, query, headers, body. */
export function sortRequests(requests: TraceRequest[]): TraceRequest[] {
  const key = (r: TraceRequest) => JSON.stringify([r.method, r.path, r.query, r.headers, r.body]);
  return [...requests].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}
