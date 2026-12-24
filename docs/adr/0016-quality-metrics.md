# ADR 0016: quality metrics, flake tracking and alerts

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

Risk R-12: emulator, simulator and CI infrastructure failures are read as product bugs, or hidden by re-runs. This project has met each of these:

- the macOS runner pool not giving the iOS job a runner ("The job was not acquired");
- Maven Central answering 429 to Gradle;
- FLAG-001, the first iOS UI test of a run, waiting 20 s for an app that was still setting up automation (ADR 0012), failing in two attempts and passing in the third with no change;
- a control call from the simulator timing out;
- XCUITest's accessibility audit giving up ("Audit failed to complete in time", Code=-56) on a slow simulator;
- and once, a real test bug (VOTE-003 [a] required the poll in the very frame the ad ended, where the shared rule says within one frame; fixed in PR #22).

Each was diagnosed by reading logs by hand. Nothing counted how often it happens, nothing kept the diagnosis, and a re-run that passed erased the evidence that the first attempt failed.

The test strategy promised visible retries, labelled failures and a flake report; nothing yet measured or showed any of it. Constraints: free services only, no secrets, Windows as the dev machine, no change to product code or existing tests, and a CI that this work must never make red.

## Decision

1. **Measure from what CI already produces.** No new test runs and no instrumentation: the jobs API (conclusions, durations, steps, attempts), failure annotations, the matching lines of failed job logs, and the JUnit artifacts plan-check already reads.

2. **A record per run attempt, written by the run itself.** A last job in `ci.yml` (`record-metrics`, `needs` every other job, `if: always()`) and a last step in `chaos.yml` write one JSON record for their own attempt and upload it under a unique name (`metrics-record-<kind>-<run id>-<attempt>`, 90 days).
   - **Per attempt** because the JUnit artifacts have fixed names and are overwritten by "re-run failed jobs": only a record written during the attempt keeps that attempt's test results. That is the evidence a flake needs.
   - **It must never fail or block the run.** Nothing needs it. Every step has `continue-on-error` and its own timeout, shorter than the job's (a job timeout would fail the run, `continue-on-error` or not). The recorder catches everything, exits 0 and writes its problems to the job summary.
   - **Its permissions are read-only:** `actions: read`, `checks: read`, `contents: read`.

3. **A collector workflow and a history branch.** `metrics.yml` runs on `workflow_run` (CI and Chaos completed), daily at an odd minute, and by hand with `backfill`.
   - **What it writes.** It merges the records into an orphan branch `metrics-data` (raw records 90 days, daily rollups 730 days) and replaces the branch with one new commit each time, so the repository holds the current history only. The size math is in docs/metrics.md.
   - **Why a branch.** It is free, versioned and readable with git, needs no service or account, and the token the workflow already has can write it.
   - **Why not artifacts or a cache.** Artifacts expire and are per run; caches are evicted.
   - **No race.** `concurrency: metrics-data` without cancel-in-progress means two collectors never write at once. GitHub keeps only one pending run per group, so every run also catches up on the last three days.
   - **Permissions per job:** collect has `contents: write`, `actions: read` and `checks: read`; alerts has `issues: write`; deploy has `pages: write` and `id-token: write`.
   - **The token is not scoped to the branch.** `contents: write` is repository-wide; the job pushes only `refs/heads/metrics-data`, and only from `main`.

4. **Backfill from the API, saying what it lacks.** For a run attempt without a record (older than this phase, or its recorder failed), the collector rebuilds one from the API: jobs, steps, annotations, log lines, and the JUnit artifact *only* for the attempt that wrote the one left, while it lasts (14 days).
   - **What the backfill sees.** Older attempts have jobs but no test results: a backfill sees a flaky iOS *job* and, from its log, the failing test's line, but no per-test history.
   - **Request budget.** The backfill spends at most 900 requests per run (the workflow token has 1,000 an hour) and continues on the next run.

5. **The flake rule.** A test or job is **flaky in a run** when it failed in one attempt and passed in another of that run, or failed in this run while it passed in another run on the same commit. Its flake rate is flaky runs / runs over its last 30 runs.
   - "Re-run failed jobs" and "re-run all jobs" both make a fail-then-pass a flake.
   - A job carried over into a later attempt counts once.
   - Mutation runs, cancelled and skipped jobs and skipped tests are not results.
   - Definitions and formulas are in docs/metrics.md.

6. **Suspected labels and human labels, kept apart.**
   - **Suspected.** `metrics/classification.yaml` maps patterns of message, failed step, job, platform, test and report position to a *suspected* `environment`, `infra` or `test`, never `product`. A failure no rule matches is "unlabelled, needs a human".
   - **Human.** `metrics/labels.yaml` holds human labels (run id, pull request or a date window; test, job or message; label, who, note, ref), which always win. The page shows both.
   - **Why not let the rules decide.** A pattern is evidence, not a diagnosis. FLAG-001's "not within 20 s" is environment on the first test of a run and could be a product bug on the fifth. A rule that guessed `product` would teach people to ignore it, and a rule that hid failures as `environment` would recreate R-12.
   - **Reliability debt.** The count of unlabelled failures on main (or flaky anywhere) is the number that makes the missing human step visible.
   - **Seeded labels.** `labels.yaml` is seeded with the failures this project diagnosed, citing ADR 0012 and PR #22. Where the run ids were not written down, a seed is a dated window, to be replaced by run ids after the first backfill.

7. **A static page.** `npm run metrics:site` renders one HTML file from the history:
   - a summary strip, the alerts, the flake and classification tables, duration trends, the scenario × platform matrix with run strips, parity, mutation and chaos health, and quarantine;
   - no backend, no script, no external resource, no tracking; the one inline style is allowed by its hash in the page's Content-Security-Policy, and every string is escaped (test names and messages come from runs, including forks' pull requests);
   - charts are hand-written SVG with a summary label and a data table each; every table region is keyboard-focusable;
   - status is an icon, a word and a colour; the colour tokens are checked for AA contrast in light and dark.

   **Checked twice:** axe-core in jsdom in the unit tests, and axe-core in real Chrome (contrast included, light and dark) plus a keyboard walk on the exact page before each deploy (`npm run test:a11y --workspace @matchday/metrics`).

   It is deployed with `upload-pages-artifact@v5` and `deploy-pages@v5` to the `github-pages` environment.

8. **Alerts as code, one issue each.** `metrics/alerts.yaml` names a metric, a window, a comparison, a threshold, a minimum number of samples and a severity.
   - **Issue lifecycle.** The collector opens one issue per firing alert (label `quality-alert`, found by a hidden marker, so dedupe survives a renamed issue). It updates the body while the alert fires, comments and closes when it clears, and reopens the same issue with a comment when it recurs.
   - **Not enough data never fires.** Below `min_samples` an alert reports "not enough data" and does nothing.
   - **Dry run.** `--dry-run` prints every value and the plan without calling GitHub.
   - **Thresholds.** Each is set so one bad event never fires it and two do; the reasoning per threshold is in docs/metrics.md, to be fitted to the backfilled data.

9. **A thin adapter, no new dependency for it.** The GitHub client is about 200 lines over global `fetch`, tested against a fake fetch: pagination, bounded retries with an injected wait, the request budget, a redirect followed without the token, the issue calls. Everything above it is tested against fakes of its interface.
   - **Zip.** Artifacts are zip files; a 60-line central-directory reader (tested on a real Windows archive) avoids a zip dependency.
   - **Dependencies.** The workspace's runtime dependencies are those plan-check already pins (`fast-xml-parser`, `yaml`, `zod`).

10. **Privacy.**
    - **What a record keeps:** ids, names, durations, conclusions, and messages.
    - **Redacted before storing:** GitHub tokens, JWTs, cloud keys, authorization and bearer values, credentials in URLs, secret-like query parameters and `password=` pairs.
    - **Shortened:** absolute paths become their file name.
    - **Not kept:** no log is kept whole, only the matching lines, and no person's name beyond the GitHub handle in a human label.
    - **Untrusted artifacts:** a record artifact may only describe the run it came from; one that names another run is refused and the attempt is backfilled instead.

## Consequences

- CI gains one job (`record-metrics`, about a minute after the others finish) and chaos gains two final steps. No existing job, step or test changed.
- The record job lists every other job in `needs`; a new job must be added there too, or its record arrives one job short. The record still shows it, because it reads every job from the API.
- Every red run now needs a label, in `metrics/labels.yaml` or in its pull request (CLAUDE.md); unlabelled red runs on main show up as debt and, after 7 days, as an alert.
- The dashboard has history on day one only after the first backfill (docs/metrics.md, "First collection"). Test-level history starts with this phase's records; before that it is job-level only.
- The history branch rewrites itself on every update: its git log is not an audit trail. A record's own `recorded_at` and `source` (live or backfill) say where it came from.

## What it cannot tell us

- **Whether a label is right.** A suspected label is a pattern match; a human label is one person's diagnosis. Neither is checked against the code.
- **A flake nobody re-ran.** A failure not re-run is a plain failure; it becomes a flake only if an attempt or a run on the same commit passes.
- **"Flaky by sha" on pull requests.** A pull request run tests GitHub's merge commit, so two runs of one head sha may test different merge results if main moved in between.
- **Per-test history from before this phase,** or of attempts whose JUnit artifact was overwritten or expired.
- **Why a job was slow.** Durations come from the jobs API (queueing excluded); there are no runner metrics (CPU, memory, simulator boot time) beyond what the logs say.
- **Anything about production.** There is none (not-tested.md).
- **Records from fork pull requests are their authors' data.** A fork cannot write another run's record, but it can make its own run look red or green. The page escapes everything; the numbers from a fork's run are as trustworthy as the fork.
