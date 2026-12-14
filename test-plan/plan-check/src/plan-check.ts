/**
 * plan-check: scenario files + JUnit reports -> a scenario x platform matrix,
 * and the problems that fail CI. See test-plan/plan-check/README.md and
 * docs/adr/0005-plan-check.md.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { checkQuarantine, parseConfig, parseQuarantine } from './config';
import type { QuarantineEntry } from './config';
import { readElementIds, readLiveSimScenarios, readRiskIds } from './context';
import type { PlanContext } from './context';
import { parseJUnit } from './junit';
import type { TestCase } from './junit';
import { extractScenarioId, variantOf } from './scenario-id';
import { PLATFORMS } from './types';
import type { Cell, PlanCheckResult, Platform, Problem, Row, Scenario, Status } from './types';
import { validateScenarioFiles } from './validate';

export interface PlanCheckOptions {
  /** Repo root: test-plan/, docs/ and live-sim/ are read from here. */
  root: string;
  /** Check scenarios, quarantine and config only; read no reports. */
  validateOnly?: boolean;
  /** Folder with <platform>/*.xml. Default: the config's reports_dir under root. */
  reportsDir?: string;
  /** YYYY-MM-DD (UTC): quarantine expiry is compared with it. */
  today: string;
  /** The config file. Default: test-plan/plan-check.config.yaml under root. */
  configFile?: string;
  /** Defaults: test-plan/quarantine.yaml, test-plan/scenarios, the config's active_platforms. */
  quarantineFile?: string;
  scenariosDir?: string;
  activePlatforms?: Platform[];
}

interface FoundTest extends TestCase {
  platform: Platform;
  file: string;
}

function error(code: string, message: string, file?: string): Problem {
  return { level: 'error', code, message, ...(file ? { file } : {}) };
}

function readText(file: string, problems: Problem[]): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    problems.push(error('missing-input', `cannot read ${file}`, file));
    return null;
  }
}

function result(
  options: PlanCheckOptions,
  activePlatforms: Platform[],
  rows: Row[],
  problems: Problem[],
): PlanCheckResult {
  return {
    mode: options.validateOnly ? 'validate-only' : 'full',
    date: options.today,
    platforms: [...PLATFORMS],
    activePlatforms,
    rows,
    problems,
    exitCode: problems.some((p) => p.level === 'error') ? 1 : 0,
  };
}

export function runPlanCheck(options: PlanCheckOptions): PlanCheckResult {
  const { root } = options;
  const problems: Problem[] = [];

  // ---- config and repo context
  const configFile = options.configFile ?? path.join(root, 'test-plan', 'plan-check.config.yaml');
  const configText = readText(configFile, problems);
  const parsedConfig = configText === null ? null : parseConfig(configText, configFile);
  problems.push(...(parsedConfig?.problems ?? []));
  const risks = readText(path.join(root, 'docs', 'risk-register.md'), problems);
  const elements = readText(path.join(root, 'test-plan', 'element-ids.md'), problems);
  const liveSimDir = path.join(root, 'live-sim', 'scenarios');
  if (!existsSync(liveSimDir))
    problems.push(error('missing-input', `cannot read ${liveSimDir}`, liveSimDir));
  const config = parsedConfig?.config;
  if (!config || risks === null || elements === null || !existsSync(liveSimDir)) {
    return result(options, options.activePlatforms ?? [], [], problems);
  }
  const ctx: PlanContext = {
    riskIds: readRiskIds(risks),
    elementIds: readElementIds(elements),
    liveSimScenarios: readLiveSimScenarios(liveSimDir),
  };
  const activePlatforms = options.activePlatforms ?? config.active_platforms;

  // ---- scenarios
  const scenariosDir = options.scenariosDir ?? path.join(root, 'test-plan', 'scenarios');
  const names = existsSync(scenariosDir)
    ? readdirSync(scenariosDir)
        .filter((f) => f.endsWith('.yaml'))
        .sort()
    : [];
  if (names.length === 0) {
    problems.push(
      error('no-scenarios', `no scenario files (*.yaml) in ${scenariosDir}`, scenariosDir),
    );
  }
  const files = names.map((file) => ({
    file,
    text: readFileSync(path.join(scenariosDir, file), 'utf8'),
  }));
  const validated = validateScenarioFiles(files, ctx);
  problems.push(...validated.problems);
  const scenarios = [...validated.scenarios].sort((a, b) => a.id.localeCompare(b.id));

  // ---- quarantine
  const quarantineFile = options.quarantineFile ?? path.join(root, 'test-plan', 'quarantine.yaml');
  let quarantine: QuarantineEntry[] = [];
  if (existsSync(quarantineFile)) {
    const parsed = parseQuarantine(readFileSync(quarantineFile, 'utf8'), quarantineFile);
    const checked = checkQuarantine(parsed.entries, scenarios, options.today, quarantineFile);
    problems.push(...parsed.problems, ...checked.problems);
    quarantine = checked.active;
  }

  // ---- reports
  const tests: FoundTest[] = [];
  if (!options.validateOnly) {
    const reportsDir = options.reportsDir ?? path.resolve(root, config.reports_dir);
    for (const platform of activePlatforms) {
      tests.push(...readReports(reportsDir, platform, problems));
    }
  }
  const known = new Set(scenarios.map((s) => s.id));
  const byCell = new Map<string, FoundTest[]>();
  for (const test of tests) {
    const id = extractScenarioId(test.name);
    if (id === null) continue;
    if (!known.has(id)) {
      problems.push(
        error(
          'unknown-scenario-id',
          `${test.platform} ${test.file}: test "${test.name}" names ${id}, which is not a scenario in test-plan/scenarios (a typo?)`,
          test.file,
        ),
      );
      continue;
    }
    const key = `${id} ${test.platform}`;
    byCell.set(key, [...(byCell.get(key) ?? []), test]);
  }

  // ---- matrix
  const rows = scenarios.map((scenario) => {
    const cells = {} as Record<Platform, Cell>;
    for (const platform of PLATFORMS) {
      const found = byCell.get(`${scenario.id} ${platform}`) ?? [];
      cells[platform] = cellFor(scenario, platform, found, {
        options,
        activePlatforms,
        quarantine,
        problems,
      });
    }
    return { ...scenario, cells };
  });

  return result(options, activePlatforms, rows, problems);
}

function readReports(reportsDir: string, platform: Platform, problems: Problem[]): FoundTest[] {
  const dir = path.join(reportsDir, platform);
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.xml'))
        .sort()
    : [];
  if (files.length === 0) {
    problems.push(
      error(
        'no-reports',
        `no JUnit reports for active platform ${platform} in ${dir}: it cannot be verified`,
        dir,
      ),
    );
    return [];
  }
  const out: FoundTest[] = [];
  for (const name of files) {
    const file = path.join(dir, name);
    try {
      out.push(...parseJUnit(readFileSync(file, 'utf8')).map((t) => ({ ...t, platform, file })));
    } catch (e) {
      problems.push(error('bad-report', `${platform} ${file}: ${(e as Error).message}`, file));
    }
  }
  return out;
}

type Outcome = 'none' | 'passed' | 'failed' | 'skipped';

function outcome(list: readonly TestCase[]): Outcome {
  if (list.length === 0) return 'none';
  if (list.some((t) => t.outcome === 'failed')) return 'failed';
  if (list.some((t) => t.outcome === 'passed')) return 'passed';
  return 'skipped';
}

/** Status from the tests alone (no quarantine), for a listed, active platform. */
function evaluate(
  tests: readonly FoundTest[],
  scenario: Scenario,
  platform: Platform,
): { status: Status; detail: string } {
  if (!scenario.orderBoth) {
    const failed = tests.filter((t) => t.outcome === 'failed').length;
    switch (outcome(tests)) {
      case 'none':
        return { status: 'missing', detail: 'no test' };
      case 'failed':
        return { status: 'failed', detail: `${failed} of ${tests.length} failed` };
      case 'passed':
        return {
          status: 'passed',
          detail: `${tests.length} ${tests.length === 1 ? 'test' : 'tests'}`,
        };
      case 'skipped':
        return { status: 'skipped-only', detail: `${tests.length} skipped` };
    }
  }
  const a = outcome(tests.filter((t) => variantOf(t.name, platform) === 'a'));
  const b = outcome(tests.filter((t) => variantOf(t.name, platform) === 'b'));
  if (a === 'failed' || b === 'failed') {
    const which = a === 'failed' && b === 'failed' ? '[a] and [b]' : a === 'failed' ? '[a]' : '[b]';
    return { status: 'failed', detail: `${which} failed` };
  }
  if (a === 'passed' && b === 'passed') return { status: 'passed', detail: '[a] and [b] passed' };
  if (a === 'none' && b === 'none') return { status: 'missing', detail: 'no [a] or [b] test' };
  if (a !== 'passed' && b !== 'passed')
    return { status: 'skipped-only', detail: '[a] and [b] skipped or absent' };
  const passed = a === 'passed' ? 'a' : 'b';
  const other = passed === 'a' ? b : a;
  return {
    status: 'missing',
    detail:
      other === 'none'
        ? `only [${passed}]; needs [a] and [b]`
        : `only [${passed}] passed, the other was skipped; needs [a] and [b]`,
  };
}

function cellFor(
  scenario: Scenario,
  platform: Platform,
  found: FoundTest[],
  run: {
    options: PlanCheckOptions;
    activePlatforms: Platform[];
    quarantine: QuarantineEntry[];
    problems: Problem[];
  },
): Cell {
  const names = found.map((t) => t.name);
  if (!scenario.platforms.includes(platform)) {
    if (found.length > 0) {
      run.problems.push({
        level: 'warning',
        code: 'unlisted-platform',
        message: `${scenario.id}: ${names.join(', ')} on ${platform}, which ${scenario.file} does not list (add the platform or fix the test name)`,
      });
    }
    return {
      status: 'not-applicable',
      detail: `${scenario.file} does not list ${platform}`,
      tests: names,
    };
  }
  if (!run.activePlatforms.includes(platform)) {
    return {
      status: 'planned',
      detail: `${platform} is not active yet (plan-check.config.yaml)`,
      tests: names,
    };
  }
  if (run.options.validateOnly)
    return { status: 'pending', detail: 'reports not read (--validate-only)', tests: [] };

  if (scenario.orderBoth) {
    for (const test of found.filter((t) => variantOf(t.name, platform) === null)) {
      const suffix = platform === 'tv-web' ? '" [a]" or " [b]"' : '"__a" or "__b"';
      run.problems.push({
        level: 'warning',
        code: 'missing-variant-suffix',
        file: test.file,
        message: `${platform} test "${test.name}" implements ${scenario.id}, which runs in both arrival orders: end its name with ${suffix}; it is not counted`,
      });
    }
  }

  const { status, detail } = evaluate(found, scenario, platform);
  const entry = run.quarantine.find((e) => e.scenario === scenario.id && e.platform === platform);
  if (entry) {
    return {
      status: 'quarantined',
      detail: `${status}; owner ${entry.owner}, until ${entry.expires}, ${entry.issue}`,
      tests: names,
    };
  }
  if (status === 'missing' || status === 'skipped-only') {
    const what =
      status === 'skipped-only'
        ? `has only skipped tests on ${platform} (a skipped test proves nothing)`
        : found.length === 0
          ? `has no test on ${platform}`
          : `has no complete test on ${platform}: ${detail}`;
    const p0 = scenario.priority === 'P0';
    run.problems.push({
      level: p0 ? 'error' : 'warning',
      code: p0 ? 'p0-missing' : 'missing',
      message: `${scenario.priority} scenario ${scenario.id} ${what}`,
    });
  }
  return { status, detail, tests: names };
}
