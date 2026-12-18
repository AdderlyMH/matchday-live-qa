export const PLATFORMS = ['tv-web', 'android', 'ios'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PRIORITIES = ['P0', 'P1', 'P2'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** An error fails plan-check (exit 1); a warning is reported and exits 0. */
export interface Problem {
  level: 'error' | 'warning';
  /** Stable kebab-case code, for example p0-missing or unknown-scenario-id. */
  code: string;
  message: string;
  file?: string;
}

/** A validated scenario file: the fields plan-check needs. */
export interface Scenario {
  id: string;
  title: string;
  priority: Priority;
  risks: string[];
  platforms: Platform[];
  /** Some step has `order: both`: each platform needs an [a] and a [b] test. */
  orderBoth: boolean;
  /**
   * Flags the scenario also runs with, on (migration parity runs, phase 7):
   * a run named with the flag suffix counts for this scenario.
   */
  parityFlags?: string[];
  /** Platforms where the parity runs are required (phase 7B); absent: optional on every platform. */
  parityPlatforms?: Platform[];
  /** Platforms that come in a later phase (not in `platforms`): platform -> phase, shown as planned. */
  planned?: Partial<Record<Platform, string>>;
  file: string;
}

export type Status =
  | 'passed'
  | 'failed'
  | 'skipped-only'
  | 'quarantined'
  | 'missing'
  | 'planned'
  | 'pending'
  | 'not-applicable';

export interface Cell {
  status: Status;
  detail: string;
  /** Names of the tests found for this scenario on this platform, in report order. */
  tests: string[];
}

export interface Row extends Scenario {
  cells: Record<Platform, Cell>;
}

export interface PlanCheckResult {
  mode: 'full' | 'validate-only';
  /** The day the check ran (YYYY-MM-DD, UTC): quarantine expiry is compared with it. */
  date: string;
  platforms: Platform[];
  activePlatforms: Platform[];
  rows: Row[];
  problems: Problem[];
  exitCode: 0 | 1;
}
