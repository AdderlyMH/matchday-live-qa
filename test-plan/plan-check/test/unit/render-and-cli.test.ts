import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main, USAGE } from '../../src/cli';
import * as api from '../../src/index';
import { runPlanCheck } from '../../src/plan-check';
import { renderConsole, renderMarkdown, toJson } from '../../src/render';

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const REPO = path.join(FIXTURES, 'repo');
const TODAY = '2026-12-14';

function result(situation: string) {
  return runPlanCheck({
    root: REPO,
    reportsDir: path.join(FIXTURES, 'junit-reports', situation),
    today: TODAY,
  });
}

describe('renderConsole', () => {
  test('a table with one row per scenario and one column per platform, then the problems and the verdict', () => {
    const text = renderConsole(result('p0-missing'));
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/^scenario\s+priority\s+tv-web\s+android\s+ios$/);
    expect(text).toMatch(/VOTE-001\s+P0\s+passed\s+MISSING\s+planned/);
    expect(text).toMatch(/AXE-001\s+P1\s+passed\s+-\s+-/);
    expect(text).toContain('ERROR   P0 scenario VOTE-001 has no test on android');
    expect(text).toContain('plan-check: FAILED (1 error, 0 warnings)');
  });

  test('a clean run says so', () => {
    expect(renderConsole(result('all-green'))).toContain('plan-check: OK (0 errors, 0 warnings)');
  });
});

describe('renderMarkdown', () => {
  test('a table with one symbol and word per cell, a legend, and the problems', () => {
    const md = renderMarkdown(result('p0-missing'));
    expect(md).toContain('## Test plan: scenario × platform');
    expect(md).toContain('| scenario | priority | title | tv-web | android | ios |');
    expect(md).toContain(
      '| VOTE-001 | P0 | A member votes once | ✅ passed | ⛔ missing | 🗓️ planned |',
    );
    expect(md).toContain(
      '| AXE-001 | P1 | No accessibility violations | ✅ passed | ➖ n/a | ➖ n/a |',
    );
    expect(md).toContain('- ❌ **error** P0 scenario VOTE-001 has no test on android');
    expect(md).toMatch(/Active platforms: tv-web, android/);
  });

  test('every status has its symbol', () => {
    const md = renderMarkdown(result('skipped-only'));
    expect(md).toContain('⚠️ skipped-only');
    expect(renderMarkdown(result('failed'))).toContain('❌ failed');
    const quarantined = runPlanCheck({
      root: REPO,
      reportsDir: path.join(FIXTURES, 'junit-reports', 'failed'),
      quarantineFile: path.join(FIXTURES, 'quarantine', 'valid.yaml'),
      today: TODAY,
    });
    expect(renderMarkdown(quarantined)).toContain('🧊 quarantined');
    expect(
      renderMarkdown(runPlanCheck({ root: REPO, validateOnly: true, today: TODAY })),
    ).toContain('⏳ pending');
    expect(renderMarkdown(result('all-green'))).toContain('No problems.');
  });

  test('a pipe in a title does not break the table', () => {
    const r = result('all-green');
    const row = r.rows[0]!;
    const md = renderMarkdown({ ...r, rows: [{ ...row, title: 'a | b' }] });
    expect(md).toContain('a \\| b');
  });
});

describe('toJson', () => {
  test('mode, platforms, rows with cells and tests, problems and summary', () => {
    const json = toJson(result('p0-missing'));
    expect(json).toMatchObject({
      mode: 'full',
      date: TODAY,
      platforms: ['tv-web', 'android', 'ios'],
      active_platforms: ['tv-web', 'android'],
      summary: { errors: 1, warnings: 0, exit_code: 1 },
    });
    expect(json.scenarios.find((s) => s.id === 'VOTE-003')).toMatchObject({
      priority: 'P0',
      order_both: true,
      cells: {
        android: {
          status: 'passed',
          tests: ['VOTE_003_pollOpensAsAdEnds__a', 'VOTE_003_pollOpensAsAdEnds__b'],
        },
      },
    });
  });
});

describe('cli', () => {
  let out: string;
  let summary: string;
  let stdout: string[];
  let stderr: string[];

  beforeEach(() => {
    out = mkdtempSync(path.join(tmpdir(), 'plan-check-'));
    summary = path.join(out, 'summary.md');
    stdout = [];
    stderr = [];
  });

  afterEach(() => rmSync(out, { recursive: true, force: true }));

  const io = (env: Record<string, string> = {}) => ({
    cwd: REPO,
    env,
    today: TODAY,
    stdout: (s: string) => stdout.push(s),
    stderr: (s: string) => stderr.push(s),
  });

  test('a full run writes matrix.json and matrix.md, prints the table and returns the exit code', () => {
    const reports = path.join(FIXTURES, 'junit-reports', 'p0-missing');
    expect(main(['--reports', reports, '--out', out], io())).toBe(1);
    const json = JSON.parse(readFileSync(path.join(out, 'matrix.json'), 'utf8')) as {
      summary: { exit_code: number };
    };
    expect(json.summary.exit_code).toBe(1);
    expect(readFileSync(path.join(out, 'matrix.md'), 'utf8')).toContain('⛔ missing');
    expect(stdout.join('')).toContain('plan-check: FAILED');
    expect(stdout.join('')).toContain(path.join(out, 'matrix.md'));
  });

  test('--validate-only exits 0 on a valid plan without reports; the default out is <root>/reports/plan-check', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plan-check-root-'));
    try {
      // a copy of the fixture repo, so the default output folder is inside a temp dir
      for (const rel of [
        'test-plan/plan-check.config.yaml',
        'test-plan/quarantine.yaml',
        'test-plan/element-ids.md',
        'docs/risk-register.md',
        'live-sim/scenarios/fixture-match.yaml',
        'test-plan/scenarios/VOTE-001.yaml',
      ]) {
        const target = path.join(root, rel);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(path.join(REPO, rel)));
      }
      expect(main(['--validate-only', '--root', root], io())).toBe(0);
      expect(existsSync(path.join(root, 'reports', 'plan-check', 'matrix.json'))).toBe(true);
      expect(stdout.join('')).toMatch(/VOTE-001\s+P0\s+pending\s+pending\s+planned/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('GITHUB_STEP_SUMMARY gets the markdown appended', () => {
    writeFileSync(summary, '# earlier step\n');
    main(['--validate-only', '--out', out], io({ GITHUB_STEP_SUMMARY: summary }));
    const text = readFileSync(summary, 'utf8');
    expect(text.startsWith('# earlier step\n')).toBe(true);
    expect(text).toContain('## Test plan: scenario × platform');
  });

  test('relative --reports and --out are resolved against the working folder', () => {
    const code = main(
      [
        '--reports',
        path.relative(REPO, path.join(FIXTURES, 'junit-reports', 'all-green')),
        '--out',
        path.relative(REPO, out),
      ],
      io(),
    );
    expect(code).toBe(0);
    expect(existsSync(path.join(out, 'matrix.md'))).toBe(true);
  });

  test('--config reads another config file instead of test-plan/plan-check.config.yaml', () => {
    // The fixture repo's own config lists tv-web and android; this one only tv-web.
    const config = path.join(out, 'only-web.yaml');
    writeFileSync(config, 'active_platforms: [tv-web]\nreports_dir: reports/junit\n');
    const reports = path.join(FIXTURES, 'junit-reports', 'all-green');
    expect(main(['--config', config, '--reports', reports, '--out', out], io())).toBe(0);
    expect(stdout.join('')).toMatch(/VOTE-001\s+P0\s+passed\s+planned\s+planned/);
  });

  test('a relative --config is resolved against the working folder, and its reports_dir against the root', () => {
    const config = path.join(out, 'relative.yaml');
    writeFileSync(config, 'active_platforms: [tv-web, android]\nreports_dir: reports/junit\n');
    const reports = path.join(FIXTURES, 'junit-reports', 'all-green');
    expect(
      main(['--config', path.relative(REPO, config), '--reports', reports, '--out', out], io()),
    ).toBe(0);
    expect(stdout.join('')).toMatch(/VOTE-001\s+P0\s+passed\s+passed\s+planned/);
  });

  test('a --config file that does not exist is a broken plan (exit 1) naming the file', () => {
    const missing = path.join(out, 'nope.yaml');
    expect(main(['--config', missing, '--validate-only', '--out', out], io())).toBe(1);
    expect(stdout.join('')).toContain('nope.yaml');
  });

  test.each([
    [['--nope']],
    [['--reports']],
    [['--config']],
    [['--out', '--validate-only']],
    [['extra']],
  ])('bad arguments %p exit 2 with the usage', (argv) => {
    expect(main(argv, io())).toBe(2);
    expect(stderr.join('')).toContain(USAGE);
  });

  test('--help prints the usage and exits 0', () => {
    expect(main(['--help'], io())).toBe(0);
    expect(stdout.join('')).toContain(USAGE);
  });
});

describe('public entry point (src/index.ts)', () => {
  test('exports the API other tools use', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'USAGE',
        'extractScenarioId',
        'main',
        'parseJUnit',
        'renderConsole',
        'renderMarkdown',
        'runPlanCheck',
        'toJson',
        'variantOf',
      ].sort(),
    );
  });
});
