import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { ProxyOptions } from 'vite';

/**
 * The browser only talks to its own origin: /live-sim/* goes to live-sim and
 * /vote/* to vote-service, prefix stripped, WebSocket upgrades included. The
 * same proxy serves `vite` (dev) and `vite preview`. Targets can be changed
 * with LIVE_SIM_URL and VOTE_URL (the names the smoke suite uses).
 */
const liveSimTarget = process.env.LIVE_SIM_URL || 'http://127.0.0.1:4000';
const voteTarget = process.env.VOTE_URL || 'http://127.0.0.1:4100';

function route(prefix: string, target: string): ProxyOptions {
  return {
    target,
    ws: true,
    changeOrigin: true,
    rewrite: (path) => path.slice(prefix.length) || '/',
  };
}

const proxy: Record<string, ProxyOptions> = {
  '^/live-sim(/|$)': route('/live-sim', liveSimTarget),
  '^/vote(/|$)': route('/vote', voteTarget),
};

export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
  build: { outDir: 'dist', sourcemap: true },
});
