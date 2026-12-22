/**
 * Grafana's database role (metrics/grafana/postgres-init/01-reader.sql) can
 * read the metrics tables and change nothing. Needs the Compose project.
 */
import { join } from 'node:path';
import { Client } from 'pg';
import { loadAlerts } from '../../src/config';
import { buildDashboard } from '../../src/dashboard';
import { parityWorlds } from '../../src/grafana/fixtures';
import { worldInput } from '../../src/grafana/parity';
import { grafanaRows } from '../../src/grafana/rows';
import { pgOptions, storeRows } from '../../src/grafana/store';

const alerts = loadAlerts(join(__dirname, '..', '..', 'alerts.yaml'));

async function asReader<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const password = process.env.METRICS_PG_READER_PASSWORD;
  if (!password) throw new Error('METRICS_PG_READER_PASSWORD is not set');
  const client = new Client({ ...pgOptions(process.env), user: 'grafana_reader', password });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

test('grafana_reader reads the tables the loader wrote, and can neither write nor drop them', async () => {
  // Its own load: the tables are new ones, created by the loader's role.
  const world = parityWorlds()[0]!;
  await storeRows(
    pgOptions(process.env),
    grafanaRows(buildDashboard(worldInput(world, alerts)), alerts, 'access test'),
  );
  const outcome = await asReader(async (c) => {
    const read = await c.query('SELECT count(*)::int AS n FROM alert_metric');
    const tryIt = (sql: string) =>
      c.query(sql).then(
        () => 'allowed',
        (e: Error) => e.message,
      );
    return {
      read: (read.rows[0] as { n: number }).n > 0,
      insert: await tryIt(
        "INSERT INTO load_info (source, ci_records, chaos_records, computed_at) VALUES ('x', 0, 0, now())",
      ),
      drop: await tryIt('DROP TABLE alert_metric'),
      create: await tryIt('CREATE TABLE grafana_was_here (x int)'),
    };
  });
  expect(outcome).toEqual({
    read: true,
    insert: 'permission denied for table load_info',
    drop: 'must be owner of table alert_metric',
    create: 'permission denied for schema public',
  });
});
