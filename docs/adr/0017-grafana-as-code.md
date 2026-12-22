# ADR 0017: Grafana as code, with alert parity

- **Status:** Accepted
- **Date:** 2026-12-22

## Context

Phase 8A (ADR 0016) computes the quality metrics in TypeScript, keeps them on the `metrics-data` branch, raises alerts as GitHub issues and builds a static page. Teams often read such numbers in Grafana, and the job description asks for dashboards. A Grafana built by hand would bring two problems:

- **A second definition of each metric.** SQL in a panel or an alert rule that recomputes a pass rate or a flake rate would drift from `metrics/src/analyse.ts`, and the two would disagree without anyone noticing.
- **Rules nobody can review.** Alert rules clicked together in a UI have no diff, no review and no test. A wrong operator (`<` for `<=`) on a threshold is invisible until the alert fires, or fails to.

The first backfill (2026-12-21) also showed three defects in 8A that make the numbers less useful:

- **No pull request on backfilled records.** 48 of the 50 backfilled pull-request records had `pr: null`, because GitHub lists no pull request on a run once its pull request is merged or closed. So every `pr:` entry of `labels.yaml` matched nothing.
- **`test:` filters missed failures without JUnit.** A filter never matched a failed job without JUnit, although its message started with the test name.
- **Knock-on failures were counted.** plan-check and parity failing on a missing `junit-ios` or `parity-ios` artifact, after the iOS UI tests were cancelled, counted as failures of their own. They needed a hand-written label.

Constraints: free services only, no committed secrets, Windows as the dev machine, nothing loosened.

## Decision

1. **Grafana OSS and PostgreSQL as a separate Compose project** (`docker-compose.metrics.yml`, project `matchday-metrics`).
   - **Pinned images.** `grafana/grafana:13.4.1` (the OSS edition; `grafana/grafana-oss` stopped at 13.0.2) and `postgres:19.0-alpine3.25`, the current releases on 2026-12-22.
   - **Local only.** Ports are bound to 127.0.0.1.
   - **No plugin.** Grafana uses only its built-in PostgreSQL data source. Plugin preinstall, update checks, reporting and the news feed are off, so nothing is fetched from grafana.com.
   - **No committed password.** Compose refuses to start without three passwords from the environment (`${VAR:?...}`). CI generates random ones per run and masks them.
   - **Least privilege.** Grafana reads as `grafana_reader`, which can SELECT and nothing else (`postgres-init/01-reader.sql`). The loader writes as the database owner. A test proves the reader cannot insert, drop or create.

2. **TypeScript stays the only definition of a metric.** `npm run metrics:grafana:load` runs the same `buildDashboard` as the page and the issue sync. It writes the results to six plain tables (`src/grafana/store.ts`): the loaded data, the alert metrics (value and sample count per alert), daily series, failures, flakes and job durations.
   - **SQL only selects.** The tables have no view, function or computed column. Each load replaces them in one transaction, so Grafana never reads a half-loaded state.
   - **Rates come from TypeScript.** The two daily rates are computed with `stats.ratio`, the function the rest of the code uses.

3. **Provisioning from files, generated, with a drift check.** Grafana gets everything from `metrics/grafana/provisioning`, and its UI cannot change any of it (`editable: false`, `allowUiUpdates: false`, file provenance):
   - **The data source**, static.
   - **The alert rules** (`provisioning/alerting/rules.yaml`), generated from `metrics/alerts.yaml`.
   - **The dashboard** (`dashboards/quality.json`), generated.

   **How a rule is built.** Each rule reads its alert's `value`, only when there is one and it has `min_samples` samples:

   ```sql
   SELECT value FROM alert_metric WHERE alert = '<name>' AND value IS NOT NULL AND samples >= <min_samples>
   ```

   Then a server-side math expression `$A <op> <threshold>` fires on 1. No row is NoData, the evaluator's "insufficient"; a query error is Error, never "ok".

   **The drift check.** `npm run metrics:grafana:check` (also a unit test, so it runs in `npm test`) fails with the file and the first differing line when the committed files are not what `alerts.yaml` generates. A change to an alert goes into `alerts.yaml`, then `npm run metrics:grafana:generate`.

4. **Alert parity, against the real Grafana.** Three fixtures (`src/grafana/fixtures.ts`) put every alert in one state:
   - **firing:** each alert fires.
   - **ok:** no alert fires, and each value sits on its threshold where it can: pass rate 0.95, flake rate 0.05, p95 growth 0.5, debt age 7 days, 0 expired entries.
   - **insufficient:** each alert with `min_samples` above 0 is one sample short.

   For each fixture, the test loads it, takes Grafana's clock from the `Date` header, and waits, with a 60-second deadline, until every rule's last evaluation started at least a second later. It then compares Grafana's state from its rule API with the TypeScript evaluator's: Alerting is firing, Normal is ok, NoData is insufficient. A unit test checks that the fixtures still give those states without Grafana. The same parity runs on the real history in CI.

5. **A mutation proof.** `npm run metrics:grafana:mutations` edits the generated `rules.yaml` the way a hand edit would. Each of eight mutations changes one threshold, operator or `min_samples`. For each, it reloads Grafana's alerting provisioning and requires two failures:
   - the drift check;
   - the parity, in at least one fixture.

   It restores the file after every mutation, also on error. The results go to `reports/grafana/mutations.md` (table in docs/metrics.md).

6. **One CI job**, `grafana` in `ci.yml`, in `record-metrics`' `needs`. It runs the drift check, random passwords, the stack, the parity and dashboard tests, the mutation proof, and the parity on the `metrics-data` branch. It uploads `reports/grafana` and the JUnit.

7. **The three 8A fixes, each reproduced by a failing test first** (`test/unit/backfill-fixes.test.ts`, on ten records copied from the first backfill):
   - **(a) Pull request from the commit.** The collector now finds the pull request of every pull-request record whose `pr` is null, new or already stored, from its commit (`commits/{sha}/pulls`, the pull request whose head is that commit). It makes one request per commit and changes only `pr`. The collect job gains `pull-requests: read`.
   - **(b) Test names in failure lines.** A job failure's lines that start with a test name (XCTest's `test_…, failed …`, also after `##[error]`, and xcodebuild's `-[Class test_…]`) name tests. A `test:` filter, in a label or a rule, matches through such a line, and a `message:` filter must match that same line.
   - **(c) Knock-on failures.** plan-check or parity failing on `Artifact not found for name: junit-…` or `parity-…`, when the job that uploads that artifact failed, timed out, was cancelled or skipped, is a knock-on. It is shown with the job it follows, and is never counted as a failure, in the rollups or as debt. When that job succeeded, the missing artifact is a failure of its own. The hand-written knock-on label in `labels.yaml` matched 13 failures on the real history, all knock-ons now, and was removed.

## Consequences

- **CI gains one job** of a few minutes. A new job still goes into `record-metrics`' `needs`.
- **An alert change is two files.** `alerts.yaml` and the regenerated rules go into one commit, or the drift check fails. The parity fixtures assume the committed thresholds: a threshold change that breaks a fixture fails the fixture unit test first, and the fixture is then moved with it.
- **The metrics workspace gains a runtime dependency,** `pg` 8.23.1, the PostgreSQL client for the loader.
- **The static page and the issues stay.** Grafana is a second view of the same numbers, for local use and CI. It is not deployed anywhere.
- **Pull request numbers.** Pull-request records stored before this phase get their number on the next collection. A commit no pull request has as its head keeps `pr: null` and is reported in the job summary.

## What it cannot tell us

- **Grafana's alert notifications.** No contact point is configured. Parity covers the state Grafana computes, not delivery; the GitHub issues remain the notification.
- **Grafana's UI.** The tests check the provisioned dashboard's panels and that each query runs. They do not check how a panel looks.
- **Grafana's evaluation schedule.** Parity waits for an evaluation that started after the load. If Grafana stopped evaluating, the test fails at its deadline; it does not tell why.
