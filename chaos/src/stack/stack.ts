/**
 * Where the chaos stack is (docker-compose.yml + docker-compose.chaos.yml) and
 * how to drive it with docker compose. Every address can be overridden by an
 * environment variable, so the same experiments run on a dev machine and in CI.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import type { ProxyConfig } from '../toxiproxy/client';

/** The repository root (this file is chaos/src/stack or chaos/dist/stack). */
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.chaos.yml'] as const;
/** Set in docker-compose.chaos.yml (`name:`); repeated so `-p` is explicit everywhere. */
export const COMPOSE_PROJECT = 'matchday-chaos';

/** Proxy names, as in chaos/toxiproxy.json. */
export const LIVE_PROXY = 'live-sim';
export const VOTE_PROXY = 'vote-service';

/** The proxies chaos/toxiproxy.json creates; the guard checks them before every run. */
export const EXPECTED_PROXIES: readonly ProxyConfig[] = [
  { name: LIVE_PROXY, listen: '0.0.0.0:6000', upstream: 'live-sim:4000' },
  { name: VOTE_PROXY, listen: '0.0.0.0:6100', upstream: 'vote-service:4100' },
];

export interface StackEndpoints {
  toxiproxy: string;
  /** Clients: through the proxies. */
  liveProxy: string;
  voteProxy: string;
  /** The experiments' own control calls: straight to the services, never through a toxic. */
  liveSimDirect: string;
  voteDirect: string;
}

function trim(url: string): string {
  return url.replace(/\/+$/, '');
}

export function endpoints(env: NodeJS.ProcessEnv = process.env): StackEndpoints {
  const pick = (name: string, fallback: string): string => trim(env[name] || fallback);
  return {
    toxiproxy: pick('CHAOS_TOXIPROXY_URL', 'http://127.0.0.1:8474'),
    liveProxy: pick('CHAOS_LIVE_PROXY_URL', 'http://127.0.0.1:6000'),
    voteProxy: pick('CHAOS_VOTE_PROXY_URL', 'http://127.0.0.1:6100'),
    liveSimDirect: pick('LIVE_SIM_URL', 'http://127.0.0.1:4000'),
    voteDirect: pick('VOTE_URL', 'http://127.0.0.1:4100'),
  };
}

/** `http://host` to `ws://host`, `https://` to `wss://`. */
export function toWs(url: string): string {
  return url.replace(/^http/, 'ws');
}

export function composeArgs(...args: string[]): string[] {
  return ['compose', '-p', COMPOSE_PROJECT, ...COMPOSE_FILES.flatMap((f) => ['-f', f]), ...args];
}

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `docker compose …` for the chaos project from the repo root and returns its output. */
export function compose(args: string[], timeoutMs = 600_000): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      'docker',
      composeArgs(...args),
      { cwd: REPO_ROOT, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}
