/**
 * The PostgreSQL tables Grafana reads (docker-compose.metrics.yml). They
 * hold numbers the TypeScript code computed (rows.ts); the schema is
 * storage only, with no view, function or computed column. Every load
 * replaces the whole content in one transaction, so Grafana never reads a
 * half-loaded state.
 */
import { Client } from 'pg';
import type { GrafanaRows } from './rows';

export const TABLES: Record<keyof GrafanaRows, readonly [column: string, type: string][]> = {
  load_info: [
    ['source', 'text NOT NULL'],
    ['note', 'text'],
    ['ci_records', 'integer NOT NULL'],
    ['chaos_records', 'integer NOT NULL'],
    ['first_run', 'timestamptz'],
    ['last_run', 'timestamptz'],
    ['computed_at', 'timestamptz NOT NULL'],
  ],
  alert_metric: [
    ['alert', 'text PRIMARY KEY'],
    ['metric', 'text NOT NULL'],
    ['severity', 'text NOT NULL'],
    ['value', 'double precision'],
    ['samples', 'integer NOT NULL'],
    ['op', 'text NOT NULL'],
    ['threshold', 'double precision NOT NULL'],
    ['min_samples', 'integer NOT NULL'],
    ['evaluator_status', 'text NOT NULL'],
  ],
  daily_metric: [
    ['day', 'date NOT NULL'],
    ['series', 'text NOT NULL'],
    ['value', 'double precision NOT NULL'],
  ],
  failure: [
    ['created_at', 'timestamptz NOT NULL'],
    ['run_id', 'bigint NOT NULL'],
    ['attempt', 'integer NOT NULL'],
    ['branch', 'text'],
    ['pr', 'integer'],
    ['kind', 'text NOT NULL'],
    ['platform', 'text'],
    ['test_or_job', 'text NOT NULL'],
    ['message', 'text NOT NULL'],
    ['suspected', 'text'],
    ['human', 'text'],
    ['label', 'text'],
    ['knock_on', 'text'],
    ['flaky', 'boolean NOT NULL'],
    ['debt', 'boolean NOT NULL'],
  ],
  flake: [
    ['kind', 'text NOT NULL'],
    ['platform', 'text'],
    ['name', 'text NOT NULL'],
    ['scenario', 'text'],
    ['runs', 'integer NOT NULL'],
    ['flaky', 'integer NOT NULL'],
    ['rate', 'double precision NOT NULL'],
  ],
  job_duration: [
    ['name', 'text NOT NULL'],
    ['recent_n', 'integer NOT NULL'],
    ['recent_p95_s', 'double precision'],
    ['previous_n', 'integer NOT NULL'],
    ['previous_p95_s', 'double precision'],
    ['growth', 'double precision'],
  ],
};

export interface Statement {
  text: string;
  values: unknown[];
}

/** Rows per INSERT (PostgreSQL allows 65,535 parameters per statement). */
const BATCH = 500;

/**
 * The statements of one load, in order: drop and create the tables (so they
 * always have the layout above; grafana_reader may read every new table,
 * postgres-init/01-reader.sql), then insert.
 */
export function loadStatements(rows: GrafanaRows): Statement[] {
  const tables = Object.keys(TABLES) as (keyof GrafanaRows)[];
  const out: Statement[] = [{ text: `DROP TABLE IF EXISTS ${tables.join(', ')}`, values: [] }];
  for (const t of tables) {
    out.push({
      text: `CREATE TABLE ${t} (${TABLES[t].map(([c, type]) => `${c} ${type}`).join(', ')})`,
      values: [],
    });
  }
  for (const t of tables) {
    const columns = TABLES[t].map(([c]) => c);
    const list = rows[t] as unknown as Record<string, unknown>[];
    for (let i = 0; i < list.length; i += BATCH) {
      const chunk = list.slice(i, i + BATCH);
      const values: unknown[] = [];
      const tuples = chunk.map((row) => {
        const start = values.length;
        for (const c of columns) values.push(row[c] ?? null);
        return `(${columns.map((_, k) => `$${start + k + 1}`).join(', ')})`;
      });
      out.push({
        text: `INSERT INTO ${t} (${columns.join(', ')}) VALUES ${tuples.join(', ')}`,
        values,
      });
    }
  }
  return out;
}

export interface PgOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** The loader's connection: METRICS_PG_PASSWORD is required; host and port default to the Compose project's. */
export function pgOptions(env: Record<string, string | undefined>): PgOptions {
  const password = env.METRICS_PG_PASSWORD;
  if (!password)
    throw new Error('METRICS_PG_PASSWORD is not set (docker-compose.metrics.yml says how)');
  return {
    host: env.METRICS_PG_HOST ?? '127.0.0.1',
    port: Number(env.METRICS_PG_PORT ?? '5433'),
    user: env.METRICS_PG_USER ?? 'metrics',
    password,
    database: env.METRICS_PG_DATABASE ?? 'matchday_metrics',
  };
}

/** Replaces the tables' content with `rows`, in one transaction. */
export async function storeRows(options: PgOptions, rows: GrafanaRows): Promise<void> {
  const client = new Client({ ...options, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const s of loadStatements(rows)) await client.query(s.text, s.values);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}
