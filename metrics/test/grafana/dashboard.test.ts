/**
 * The provisioned dashboard (src/grafana/provision.ts) as Grafana serves it:
 * the generated panels, each one's query running without an error on a
 * loaded history. Needs the Compose project (docker-compose.metrics.yml).
 */
import { join } from 'node:path';
import { loadAlerts } from '../../src/config';
import { buildDashboard } from '../../src/dashboard';
import { GrafanaApi, grafanaOptions } from '../../src/grafana/api';
import { parityWorlds } from '../../src/grafana/fixtures';
import { worldInput } from '../../src/grafana/parity';
import { DASHBOARD_UID, dashboard } from '../../src/grafana/provision';
import { grafanaRows } from '../../src/grafana/rows';
import { pgOptions, storeRows } from '../../src/grafana/store';

const repoRoot = join(__dirname, '..', '..', '..');
const alerts = loadAlerts(join(repoRoot, 'metrics', 'alerts.yaml'));

test('every panel of the generated dashboard is there, and its query runs without an error', async () => {
  const world = parityWorlds().find((w) => w.name === 'firing')!;
  const input = worldInput(world, alerts);
  await storeRows(
    pgOptions(process.env),
    grafanaRows(buildDashboard(input), alerts, 'dashboard test (firing fixture)'),
  );
  const grafana = new GrafanaApi(grafanaOptions(process.env));
  const served = await grafana.dashboard(DASHBOARD_UID);
  expect(served.panels.map((p) => p.title)).toEqual(dashboard().panels.map((p) => p.title));

  const results: Record<string, string> = {};
  for (const panel of served.panels) {
    for (const target of panel.targets ?? []) {
      // The fixture's history ends at its own "now"; the panels' time range covers it.
      const { error, rows } = await grafana.query(
        target,
        String(world.now.getTime() - 90 * 86_400_000),
        String(world.now.getTime()),
      );
      results[panel.title] = error ?? (rows > 0 ? 'rows' : 'no rows');
    }
  }
  expect(results).toEqual({
    'Loaded data': 'rows',
    'Alert metrics (computed by metrics/src/alerts.ts)': 'rows',
    'Main pass rate per day (first attempt)': 'rows',
    'Flaky results per day': 'rows',
    'Failures per day by label, and knock-ons': 'rows',
    // The fixture's jobs have durations but no start and end times: no wall time.
    'CI time on main per day': 'no rows',
    // The firing fixture's nightly chaos runs have no CH-003 number.
    'Chaos: CH-003 attempt p95 (worst iteration)': 'no rows',
    'Job duration p95, last 30 days against the 30 before': 'rows',
    'Flaky tests and jobs (worst first)': 'rows',
    'Failures (newest first)': 'rows',
  });
});
