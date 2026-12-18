/**
 * The migration parity rules as tv-web's tests use them: the shared ids
 * (test-plan/element-ids.md), the allowed differences
 * (test-plan/parity/allowed-differences.yaml), and the comparer from
 * test-plan/parity. Used by the e2e parity trace and PARITY-001, and by the
 * component tests in jsdom, so a v1/v2 difference is judged the same way
 * everywhere. Node only (it reads files); no Puppeteer.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { comparePairs, formatDifference, parseAllowedDifferences } from '@matchday/parity';
import type { AllowedDifference, Trace, TraceStep } from '@matchday/parity';
import { readSharedIds } from './dom-contract';
import type { DomContract, SharedIds } from './dom-contract';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
export const ELEMENT_IDS_FILE = path.join(REPO_ROOT, 'test-plan', 'element-ids.md');
export const ALLOWED_DIFFERENCES_FILE = path.join(
  REPO_ROOT,
  'test-plan',
  'parity',
  'allowed-differences.yaml',
);
export const SCENARIOS_DIR = path.join(REPO_ROOT, 'test-plan', 'scenarios');
export const PARITY_REPORTS_DIR = path.join(REPO_ROOT, 'reports', 'parity', 'tv-web');

/** The flag a v2 parity run turns on, and the suffix its test name carries (FORMAT.md). */
export const OVERLAY_FLAG = 'overlay.v2';
export const OVERLAY_SUFFIX = ` [${OVERLAY_FLAG}]`;

/**
 * Which overlay versions run: both (default), or one with E2E_OVERLAY=v1 or
 * E2E_OVERLAY=v2 (a local shortcut; npm run parity then reports the pairs
 * that are missing).
 */
export function overlayVersions(
  env: string | undefined = process.env.E2E_OVERLAY,
): ('v1' | 'v2')[] {
  if (env === undefined || env === '' || env === 'both') return ['v1', 'v2'];
  if (env === 'v1' || env === 'v2') return [env];
  throw new Error(`E2E_OVERLAY must be v1, v2 or both, not ${env}`);
}

let shared: SharedIds | null = null;
let allowed: AllowedDifference[] | null = null;

export function sharedIds(): SharedIds {
  shared ??= readSharedIds(readFileSync(ELEMENT_IDS_FILE, 'utf8'));
  return shared;
}

export function allowedDifferences(): AllowedDifference[] {
  allowed ??= parseAllowedDifferences(
    readFileSync(ALLOWED_DIFFERENCES_FILE, 'utf8'),
    ALLOWED_DIFFERENCES_FILE,
  );
  return allowed;
}

/**
 * parity_flags of test-plan/scenarios/<id>.yaml that run on tv-web: [] when it
 * lists none, or when its parity_platforms (phase 7B) leaves tv-web out.
 */
export function parityFlagsOf(scenarioId: string): string[] {
  const doc = parseYaml(readFileSync(path.join(SCENARIOS_DIR, `${scenarioId}.yaml`), 'utf8')) as {
    parity_flags?: unknown;
    parity_platforms?: unknown;
  } | null;
  const platforms = doc?.parity_platforms;
  if (Array.isArray(platforms) && !platforms.includes('tv-web')) return [];
  const flags = doc?.parity_flags;
  return Array.isArray(flags) ? flags.filter((f): f is string => typeof f === 'string') : [];
}

/** A trace step from a DOM contract and what else was seen during the step. */
export function stepOf(
  index: number,
  label: string,
  c: DomContract,
  extra: Partial<TraceStep> = {},
): TraceStep {
  return {
    index,
    label,
    ...c,
    focusPath: [],
    announced: [],
    invariants: { I1: 0, I2: 0, I3: 0, I4: 0 },
    requests: [],
    connections: [],
    ...extra,
  };
}

export function traceOf(overlay: 'v1' | 'v2', steps: TraceStep[], scenario = 'COMPONENT'): Trace {
  return { format: 1, platform: 'tv-web', scenario, variant: null, overlay, test: scenario, steps };
}

/**
 * What differs between a v1 trace and a v2 trace beyond allowed-differences.yaml,
 * one line each (empty = parity). Staleness of allowed differences is judged
 * by a full run (npm run parity), not here.
 */
export function unexplained(v1: Trace, v2: Trace): string[] {
  const result = comparePairs([{ key: v1.scenario, v1, v2 }], allowedDifferences(), {
    platform: 'tv-web',
    checkUnused: false,
  });
  const pair = result.pairs[0]!;
  return [
    ...(pair.problem === null ? [] : [pair.problem]),
    ...pair.unexplained.map(formatDifference),
  ];
}

/** Two DOM states, the first drawn by v1 and the second by v2: what differs beyond the allowed. */
export function contractDifferences(v1State: DomContract, v2State: DomContract): string[] {
  return unexplained(
    traceOf('v1', [stepOf(0, 'state', v1State)]),
    traceOf('v2', [stepOf(0, 'state', v2State)]),
  );
}
