/**
 * Alert parity (docs/adr/0017-grafana-as-code.md): for each parity fixture
 * (src/grafana/fixtures.ts: every alert firing, every alert ok on its
 * threshold, every alert short of samples), the state Grafana reports
 * through its API equals what the TypeScript evaluator decides.
 *
 * Needs the Compose project: `npm run metrics:grafana:up` with the three
 * passwords set (docker-compose.metrics.yml). Without them the test FAILS:
 * it never skips (CLAUDE.md rule 7).
 */
import { join } from 'node:path';
import { loadAlerts } from '../../src/config';
import { GrafanaApi, grafanaOptions } from '../../src/grafana/api';
import { INTENDED, parityWorlds } from '../../src/grafana/fixtures';
import { checkParity, worldInput } from '../../src/grafana/parity';
import { drift } from '../../src/grafana/provision';
import { pgOptions } from '../../src/grafana/store';
import { readFileSync } from 'node:fs';

const repoRoot = join(__dirname, '..', '..', '..');
const alerts = loadAlerts(join(repoRoot, 'metrics', 'alerts.yaml'));

test('Grafana runs the rules alerts.yaml generates (no drift), with one rule per alert', async () => {
  expect(drift(alerts, (p) => readFileSync(join(repoRoot, p), 'utf8'))).toEqual([]);
  const grafana = new GrafanaApi(grafanaOptions(process.env));
  const titles = (await grafana.ruleStates()).map((r) => r.title).sort();
  expect(titles).toEqual(alerts.map((a) => a.name).sort());
});

describe.each(parityWorlds().map((w) => [w.name, w] as const))('fixture "%s"', (name, world) => {
  test('Grafana reports, for every alert, the state the TypeScript evaluator decides', async () => {
    const result = await checkParity(name, worldInput(world, alerts), alerts, {
      grafana: new GrafanaApi(grafanaOptions(process.env)),
      pg: pgOptions(process.env),
      source: `alert-parity fixture ${name}`,
    });
    const evaluator = Object.fromEntries(result.alerts.map((a) => [a.alert, a.evaluator]));
    const grafana = Object.fromEntries(
      result.alerts.map((a) => [a.alert, a.raw ? `${a.grafana} (${a.raw})` : a.grafana]),
    );
    // The fixture still puts every alert where it is meant to be ...
    expect(evaluator).toEqual(INTENDED[name]);
    // ... and Grafana agrees with the evaluator on each one.
    expect(grafana).toEqual(evaluator);
  });
});
