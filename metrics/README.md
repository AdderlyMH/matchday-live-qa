# metrics

**Phase 8A** ([ADR 0016](../docs/adr/0016-quality-metrics.md)); **Phase 8B**, Grafana as code ([ADR 0017](../docs/adr/0017-grafana-as-code.md)). The `@matchday/metrics` workspace records every CI and chaos run attempt, keeps a history on the `metrics-data` branch, computes flake, failure-classification, pass-rate, duration, parity and chaos metrics, raises alerts as GitHub issues, and builds a static dashboard for GitHub Pages. Every metric is defined, with its formula, in [docs/metrics.md](../docs/metrics.md).

## Commands

From the repository root (PowerShell or bash):

| command | what it does |
|---|---|
| `npm run metrics:site` | Builds the dashboard into `reports/metrics-site/index.html`. Without `-- --data <folder>` it uses generated **demo data** (marked as such on the page). |
| `npm run metrics:site -- --data <history folder>` | The same from a real history (a checkout of the `metrics-data` branch, or the `metrics-history-*` artifact of a Metrics run). |
| `npm run metrics:alerts -- --dry-run` | Evaluates `alerts.yaml` and prints each value, its threshold and what the collector would do with the issues. It calls nothing. Add `--data <folder>` for real data and `--json <file>` to save the results. |
| `npm run metrics -- collect --data <folder> [--backfill]` | What the collector workflow runs. Needs `GITHUB_TOKEN` and `GITHUB_REPOSITORY`, so it normally runs in CI only. |
| `npm run test --workspace @matchday/metrics` | Unit tests (`test:ci` adds coverage, gate 85 % of lines and branches). |
| `npm run metrics:grafana:up` / `:down` | Starts (and waits for) or stops Grafana OSS and PostgreSQL (`docker-compose.metrics.yml`). Needs `METRICS_PG_PASSWORD`, `METRICS_PG_READER_PASSWORD` and `GRAFANA_ADMIN_PASSWORD` in the environment. Grafana: http://127.0.0.1:3300. |
| `npm run metrics:grafana:generate` / `:check` | Writes the provisioned alert rules and dashboard from `alerts.yaml` / fails when the committed ones differ. |
| `npm run metrics:grafana:load [-- --data <folder>]` | Loads the metrics (demo data without `--data`) into PostgreSQL. |
| `npm run metrics:grafana:test` | Alert parity on the three fixtures, the dashboard's queries, the reader role's privileges, against the running stack (`jest.grafana.config.js`). |
| `npm run metrics:grafana:parity [-- --data <folder>]` | The parity as a command, on the fixtures or on a real history. |
| `npm run metrics:grafana:mutations` | The mutation proof: eight edits of the generated rules, each must fail the drift check and the parity. Writes `reports/grafana/mutations.md`. |
| `npm run test:a11y --workspace @matchday/metrics` | axe-core in real Chrome on the demo page (or on `METRICS_SITE_HTML=<file>`), in light and dark, plus a keyboard walk. It needs Puppeteer's Chrome: `npx puppeteer browsers install chrome`. |

`record` and `record-chaos` are run by `ci.yml` and `chaos.yml` (below); they need the run's environment.

## Files

| file | what it is |
|---|---|
| `classification.yaml` | Rules that **suspect** a label (`environment`, `infra`, `test`; never `product`) from a failure's message, step, job, platform, test and position. |
| `labels.yaml` | **Human** labels (run id, pull request or a date window; label, who, note, ref). They override the suspected ones. Every red run gets one here or in its pull request (CLAUDE.md). |
| `alerts.yaml` | Alert rules: name, metric, window, comparison, threshold, minimum samples, severity. |
| `src/record.ts`, `src/chaos-record.ts`, `src/junit.ts`, `src/redact.ts` | A record from the jobs API, JUnit and the chaos summary, with secrets taken out. |
| `src/collect.ts`, `src/github.ts`, `src/zip.ts` | The live record step, the collector and the backfill; the GitHub REST adapter (global `fetch`, the workflow token); the artifact zip reader. |
| `src/history.ts`, `src/rollup.ts` | The `metrics-data` layout, retention (raw 90 days, rollups 730), the daily rollups. |
| `src/analyse.ts`, `src/stats.ts`, `src/classify.ts` | The metrics (pure functions); nearest-rank percentiles; rule and label matching. |
| `src/alerts.ts`, `src/issues.ts` | The alert evaluator; one issue per alert (open, update, comment and reopen, close). |
| `src/dashboard.ts`, `src/site/` | The page model; the HTML and hand-written SVG. |
| `src/demo.ts` | A deterministic generated history for local runs (refused in GitHub Actions). |
| `src/grafana/` | Grafana as code: the rules and dashboard generator and drift check (`provision.ts`), the rows and tables (`rows.ts`, `store.ts`), the parity fixtures and check (`fixtures.ts`, `parity.ts`, `wait.ts`, `api.ts`), the mutation proof (`mutations.ts`). |
| `grafana/` | What Grafana provisions: the data source, the dashboard provider, the generated `provisioning/alerting/rules.yaml` and `dashboards/quality.json`; `postgres-init/01-reader.sql` (Grafana's read-only role). |
| `test/fixtures/backfill/` | Ten records of the first backfill, byte for byte: the cases of the 8B fixes (`test/unit/backfill-fixes.test.ts`). |
| `test/fixtures/replay/` | The shapes of the FLAG-001 and audit-timeout incidents, replayed through the real paths (`test/unit/replay.test.ts`). |

## In CI

- **`ci.yml`, job `record-metrics`**: runs after every other job (`if: always()`) and writes `metrics-record-ci-<run id>-<attempt>` (90 days). Its permissions are `actions: read`, `checks: read` and `contents: read`. It never fails the run: every step continues on error with its own timeout, and the recorder exits 0 and writes its problems to the job summary.
- **`chaos.yml`, last two steps**: write and upload `metrics-record-chaos-<run id>-<attempt>` the same way.
- **`ci.yml`, job `grafana`**: the drift check, then the Compose project with random passwords, the alert parity and dashboard tests, the mutation proof, and the parity on the `metrics-data` history. Uploads `grafana-reports-<run id>-<attempt>`.
- **`metrics.yml`** (on `workflow_run` of CI and Chaos, daily at 05:23 UTC, and by hand with `backfill`):
  - `collect` reads the record artifacts of the last 3 days (90 with backfill), rebuilds missing attempts from the API, finds the pull request of pull-request records that have none (`pull-requests: read`), writes rollups, prunes, and force-pushes one orphan commit to `metrics-data` (main only);
  - `alerts` syncs the `quality-alert` issues;
  - `site` builds the page and runs the Chrome accessibility check on it;
  - `deploy` publishes it to Pages.

  How to run the first collection and check the deployment: [docs/metrics.md, "First collection"](../docs/metrics.md#first-collection-after-this-phase-is-merged).

## Verified only against fakes

**While phase 8A was built** the GitHub API was not called (no token on the dev machine), so everything in this list was proven only by tests against fakes and fixtures. **Since 2026-12-21 the real thing runs:** `record-metrics`, the collector, the backfill, the alert issues ([#27](https://github.com/AdderlyMH/matchday-live-qa/issues/27), [#31](https://github.com/AdderlyMH/matchday-live-qa/issues/31)) and the Pages deployment work on GitHub, and the first real history led to three fixes ([ADR 0017](../docs/adr/0017-grafana-as-code.md), decision 7). The automated tests still use fakes. The list as it stood:

- **The GitHub client** (`src/github.ts`), against a fake `fetch`:
  - endpoint paths and query strings;
  - pagination by `Link`;
  - retries;
  - the request budget;
  - the redirect to artifact and log storage;
  - the issue calls and label creation.

  The real API's answers (the jobs-per-attempt endpoint and its `run_attempt` field, annotations for a job that never got a runner, the zip GitHub serves for an artifact) are taken from GitHub's documentation, not observed.
- **The collector and the backfill** (`src/collect.ts`), against a fake of the client: which artifact belongs to which attempt, what a backfilled record lacks, the budget stop.
- **The workflows**: `record-metrics`, the chaos record steps and `metrics.yml` (the orphan commit and force push, the hand-over artifact, Pages) had not run on GitHub. Their YAML parses and is formatted; their behaviour is only what the scripts above do locally.
- **Message rules against real logs**: the iOS audit-timeout text and the xcodebuild error-line format in the replay fixtures are reconstructions (the real runs' ids and logs were not kept). The FLAG-001 text is the real `MatchdayUITestCase.swift` message, and the JUnit shape is the real Xcode 26.6 output from tools/xcresult-to-junit's fixtures.

Verified for real on this machine: every metric, rule, alert and the issue logic (unit tests); the replay of the known incidents; the page in jsdom and in Chrome (axe, light and dark, keyboard); `metrics:site` and `metrics:alerts -- --dry-run` on demo data; lint and typecheck from a tree without `dist/`.
