import path from 'node:path';
import { z } from 'zod';

const EnvSchema = z
  .object({
    VOTE_PORT: z.coerce.number().int().min(0).max(65535).default(4100),
    VOTE_HOST: z.string().min(1).default('127.0.0.1'),
    LIVE_SIM_URL: z
      .url({
        protocol: /^https?$/,
        error: 'must be an http(s) URL, for example http://127.0.0.1:4000',
      })
      .default('http://127.0.0.1:4000'),
    VOTE_CONTROL: z.string().optional(),
    VOTE_STORE: z.enum(['memory', 'file']).default('memory'),
    VOTE_DATA_DIR: z.string().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.VOTE_STORE === 'file' && !env.VOTE_DATA_DIR) {
      ctx.addIssue({
        code: 'custom',
        path: ['VOTE_DATA_DIR'],
        message: 'is required when VOTE_STORE=file',
      });
    }
  });

export interface VoteConfig {
  port: number;
  host: string;
  /** live-sim base URL, without a trailing slash. */
  liveSimUrl: string;
  /** The test control API is mounted only when VOTE_CONTROL is exactly `1`. */
  control: boolean;
  store: 'memory' | 'file';
  /** Folder for votes.jsonl (file store only). */
  dataDir: string | undefined;
}

export class ConfigError extends Error {
  constructor(details: string[]) {
    super(`Invalid vote-service environment:\n${details.map((d) => `  - ${d}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

export function readConfig(env: NodeJS.ProcessEnv): VoteConfig {
  // An empty variable means "not set", like live-sim.
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const result = EnvSchema.safeParse(present);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const e = result.data;
  return {
    port: e.VOTE_PORT,
    host: e.VOTE_HOST,
    liveSimUrl: e.LIVE_SIM_URL.replace(/\/+$/, ''),
    control: e.VOTE_CONTROL === '1',
    store: e.VOTE_STORE,
    dataDir: e.VOTE_DATA_DIR ? path.resolve(e.VOTE_DATA_DIR) : undefined,
  };
}
