-- Grafana's own role: it can read the metrics tables and nothing else. The
-- loader writes as the database owner (POSTGRES_USER, "metrics"); every table
-- it creates is readable by grafana_reader through the default privileges.
-- Runs once, when the data folder is empty (docker-entrypoint-initdb.d, with
-- ON_ERROR_STOP). The password comes from the container's environment
-- (docker-compose.metrics.yml); an unset one fails the CREATE ROLE.
\getenv reader_password METRICS_PG_READER_PASSWORD
CREATE ROLE grafana_reader LOGIN PASSWORD :'reader_password';
REVOKE ALL ON DATABASE matchday_metrics FROM PUBLIC;
GRANT CONNECT ON DATABASE matchday_metrics TO metrics, grafana_reader;
GRANT USAGE ON SCHEMA public TO grafana_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE metrics IN SCHEMA public GRANT SELECT ON TABLES TO grafana_reader;
