import path from 'node:path';
import { z } from 'zod';
import { CLOCK_MODES } from './clock/clock';
import { SCENARIO_NAME_PATTERN } from './scenario/loader';

/** Scenario files shipped with live-sim (`live-sim/scenarios`, both from `src/` and `dist/`). */
export const DEFAULT_SCENARIOS_DIR = path.resolve(__dirname, '..', 'scenarios');

const EnvSchema = z.object({
  LIVE_SIM_PORT: z.coerce.number().int().min(0).max(65535).default(4000),
  LIVE_SIM_HOST: z.string().min(1).default('127.0.0.1'),
  LIVE_SIM_CONTROL: z.string().optional(),
  LIVE_SIM_CLOCK: z.enum(CLOCK_MODES).default('manual'),
  LIVE_SIM_RATE: z.coerce.number().positive().max(1000).default(1),
  LIVE_SIM_SCENARIO: z.string().regex(SCENARIO_NAME_PATTERN).default('full-match-demo'),
  LIVE_SIM_SCENARIOS_DIR: z.string().min(1).optional(),
});

export interface Config {
  port: number;
  host: string;
  /** The test control API is mounted only when LIVE_SIM_CONTROL is exactly `1`. */
  control: boolean;
  clock: 'manual' | 'realtime';
  rate: number;
  scenario: string;
  scenariosDir: string;
}

export class ConfigError extends Error {
  constructor(details: string[]) {
    super(`Invalid live-sim environment:\n${details.map((d) => `  - ${d}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  // An empty variable means "not set", so PowerShell's `$env:X = ''` falls back to the default.
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const result = EnvSchema.safeParse(present);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const e = result.data;
  return {
    port: e.LIVE_SIM_PORT,
    host: e.LIVE_SIM_HOST,
    control: e.LIVE_SIM_CONTROL === '1',
    clock: e.LIVE_SIM_CLOCK,
    rate: e.LIVE_SIM_RATE,
    scenario: e.LIVE_SIM_SCENARIO,
    scenariosDir: e.LIVE_SIM_SCENARIOS_DIR
      ? path.resolve(e.LIVE_SIM_SCENARIOS_DIR)
      : DEFAULT_SCENARIOS_DIR,
  };
}
