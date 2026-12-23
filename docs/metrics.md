# Quality metrics

**Phase 8A** ([ADR 0016](adr/0016-quality-metrics.md), risk R-12). Numbers that answer two questions: *how healthy is our test system?* and *is this red run a product bug or an environment problem?* They come from data CI already has: the jobs API and the JUnit artifacts. Code and commands: [metrics/README.md](../metrics/README.md). The rules are in [metrics/classification.yaml](../metrics/classification.yaml), [metrics/labels.yaml](../metrics/labels.yaml) and [metrics/alerts.yaml](../metrics/alerts.yaml).

**Phase 8B** ([ADR 0017](adr/0017-grafana-as-code.md)) shows the same numbers in Grafana, provisioned from files, with alert rules generated from `alerts.yaml` and tested for parity with the TypeScript evaluator: see [Grafana](#grafana).

Every number on the dashboard is defined below, with the formula, so a reader can check it against the raw records on the `metrics-data` branch.

## Where the data comes from

- **A record per run attempt.** The last job of `ci.yml` (`record-metrics`) and the last step of `chaos.yml` write one JSON record for their own attempt and upload it as the artifact `metrics-record-<ci|chaos>-<run id>-<attempt>` (90 days).
  - A **CI record** holds:
    - every job of the attempt: conclusion, duration, failed step, the attempt it actually ran in, its steps, and for a failed job its failure annotations and the log lines that say why (redacted);
    - from the JUnit artifacts that exist at that moment (`junit-tv-web`, `junit-android`, `junit-ios`), per test: platform, scenario id, name, result, duration, failure message (redacted, at most 500 characters).
  - A **chaos record** holds per experiment the verdict, the iterations passed, the scalar key numbers of the last iteration and the failure lines, plus CH-003's `attempt_ms.p95` (the worst iteration).
- **The collector** (`.github/workflows/metrics.yml`) runs after every CI and Chaos run, daily at 05:23 UTC, and by hand. It reads the records of the runs of the last 3 days, or 90 days with `backfill`. A run attempt with no record artifact (the recorder failed, the run is older than this phase, or the artifact expired) is rebuilt from the API: a **backfilled record**.
- **What a backfilled record lacks.** The JUnit artifacts have fixed names, are overwritten by "re-run failed jobs" and expire after 14 days. A backfilled record therefore has the JUnit of a platform only for the attempt whose job wrote the artifact that is left, and only while it lasts. For other attempts the record says `junit: expired` and keeps the jobs alone (conclusion, duration, failed step, annotations, the matching log lines, since logs live 90 days). So for an old run we know *that* the iOS job failed and, from its log, usually *which* test and *why*, but there is no per-test result: test-level pass rates and test flakes start with the live records. The same holds for the chaos artifact (`chaos-reports-*`, 14 days): an older chaos run keeps its conclusion and no experiment table. A backfilled mutation run (`workflow_dispatch` with `ios_mutation`) has `mutation: null`, because the API does not give the inputs. Its steps show **that** a mutation was applied ("Apply the mutation" succeeded; without one it is skipped), not which.
- **The pull request of a pull-request run.** GitHub lists no pull request on a run once its pull request is merged or closed (and never for a fork's). So the first backfill stored `pr: null` on 48 of its 50 pull-request records, and no `pr:` entry of `labels.yaml` could match them. Since phase 8B, every collection looks up the pull request of each pull-request record that has none, new or stored, from its commit: `commits/{sha}/pulls`, the pull request whose head is that commit, else (since phase 9A) the one whose head branch is the run's: a run of an earlier push, whose pull request has moved on. A pull request that only contains the commit is no match. It makes one request per commit and changes only `pr`. When GitHub answers and nothing matches (a force-pushed or renamed branch), the collection's summary says so once, the record keeps `pr: null` with `pr_lookup: none`, and it is not asked about again. Two pull requests from one branch, neither with that head, stay ambiguous and are reported each time.
- **What is measured and what is not.**
  - Every attempt of every CI run counts.
  - Runs started by `workflow_dispatch` (the iOS mutation runs, ADR 0012) are expected to fail. They are never a result: no pass rate, no flake, no failure to label. They appear only in the mutation table.
  - A cancelled or skipped job is not a result.
  - A skipped test is not a result.
  - A job carried over by "re-run failed jobs" (it ran in an earlier attempt) counts once, in the attempt it ran in.
  - A job that never started (no runner, so no step ran) has no test results in that attempt. The JUnit artifact has a fixed name, so the one found then is an earlier attempt's. Records written before this rule (run 51179462750, attempts 2 and 4 to 9) still repeat those results.

## Metrics

**Main** means a push to `main` (`event = push`, `branch = main`). A **result** is one test or job passing or failing in one attempt.

### Pass rate per scenario and platform

For each scenario id and platform, over the last **N = 20** main runs in which the platform's tests ran: in each run take the **first attempt** in which they ran. The scenario passed there if every test carrying its id passed (both `[a]`/`[b]` variants, both overlay versions).

`pass rate = runs where the scenario passed / runs`

The dashboard shows it per cell with the run-by-run strip (oldest first).

### Main pass rate (run level)

Over the last **20** main runs, first attempt only: a run is **green** when no job failed (failure, timed_out or startup_failure). A run whose jobs were all cancelled or skipped is not counted.

`main pass rate = green runs / runs`

The first attempt is used because it is what a developer sees first, before anyone presses "re-run".

### Flaky, and the flake rate

**The rule.** For a test (platform + name) or a job, in one run:

- **flaky by attempts**: it failed in one attempt and passed in another attempt of the same run;
- **flaky by sha**: it failed in every attempt of this run while it passed in another run on the same commit (same `head_sha`);
- otherwise **fail** (failed, never passed on that sha) or **pass**.

**Re-runs.** "Re-run failed jobs" makes a new attempt in which only the failed jobs (and those that need them) run again. The others are carried over: their conclusion appears in the new attempt with `run_attempt` of the old one. They count once, in the attempt they ran in, so a carried-over job is never a second result. "Re-run all jobs" runs every job again: each counts again. Both kinds of re-run turn a fail-then-pass into a flake by attempts.

`flake rate = flaky runs / runs` over the last **30** runs in which the test or job ran (any branch: a flake is a flake wherever it happens).

**Knock-ons are not results** (phase 8B). A plan-check or parity attempt that failed as a [knock-on](#failure-classification) (the artifact it downloads is missing because the job that uploads it did not succeed) is left out of the job's results. So "knock-on in attempt 1, pass in attempt 2" is one passing run, not a flaky one. This holds in the job flake table, each job's flake rate, the overall flake rate and the daily flaky count. On the history as of 2026-12-22, plan-check went from 5 flaky runs in 30 to 0 in 30, and parity from 5 in 18 to 2 in 18. Those 2 are real comparisons that failed ("parity FAILED" with the traces present: runs 50736549859 and 50982736478), so they still count. A plan-check or parity failure on a missing artifact whose job succeeded is a result like any other, and can make the job flaky.

The **overall flake rate** on the summary strip is the sum of flaky runs over the sum of runs, across all tests and jobs in their windows. The **worst offenders** table sorts by flaky runs, then rate. It groups each one's failure messages by signature: the message without numbers, hex ids, UUIDs and absolute paths.

**Limits.**

- A pull request run tests GitHub's merge commit, not the head sha. If main moved between two runs of the same head sha, "flaky by sha" can call a real change flaky. Rare here: `main` moves only by merges.
- A flake on an attempt nobody re-ran is invisible: it is a plain failure until someone re-runs.
- A backfilled attempt without JUnit shows a flaky *job*, not which test.

### Failure classification

**A failure** is a failed test, or a failed job that no failed test of the same attempt explains. The failed test explains the failure of its platform's e2e job. `plan-check` and `parity` failing in an attempt where another job also failed are consequences, not failures.

**Knock-on failures** (phase 8B). `plan-check` or `parity` failing on `Artifact not found for name: <artifact>` is a **knock-on** when the job that uploads that artifact did not succeed in the same attempt: it failed, timed out, failed to start, was cancelled or was skipped. The artifacts and their jobs:

- `junit-tv-web` and `parity-traces`: the tv-web end-to-end job;
- `junit-android` and `parity-android`: the Android instrumented tests;
- `junit-ios` and `parity-ios`: the iOS UI tests.

A knock-on says nothing that job's own result does not say already. It is listed with the job it follows ("knock-on of iOS UI tests: cancelled"). It is never counted among the failures by label, in the daily rollups (`knock_on` is counted apart) or as debt, and needs no label. Nor is it a result in the flake numbers: a knock-on attempt never makes plan-check or parity flaky (see [Flaky, and the flake rate](#flaky-and-the-flake-rate)). When the uploading job **succeeded**, the missing artifact is a failure of its own and counts. On the history as of 2026-12-22, 13 failures are knock-ons, all of the iOS UI tests (cancelled or failed).

**A test named in a failure line** (phase 8B). A failed job without JUnit (a backfilled attempt, or a job that wrote none) keeps its failure lines. A line that starts with a test name names that test:

- XCTest's annotation `test_FLAG_001_…, failed - …`, also after the runner's `##[error]`;
- xcodebuild's `-[Module.Class test_…]`.

A test name has an underscore, so "Executed 2 tests, with …" names nothing. A `test:` filter (a human label or a rule) matches such a failure through a line that names a matching test, and a `message:` filter must then match **that same line**, so one test never borrows another one's message. The dashboard shows the named tests next to the job.

**Suspected label.** The first rule of `metrics/classification.yaml` that matches a failure's kind, platform, job, failed step, test name, position in the report and message gives a suspected `environment`, `infra` or `test`. A rule never suspects `product`. A failure that no rule matches is **unlabelled: it needs a human**.

**Human label.** The first entry of `metrics/labels.yaml` that covers the failure wins over the suspected one. An entry names a run id (and attempt), a pull request, or a date window, and then a test, job, message or platform; it records `label`, `who`, `note` and `ref`. The dashboard shows the suspected label (with its rule), the human label (with who and the reference) and the one that counts.

**Reliability debt** is the number of failures with no label at all (neither human nor suspected) that are on main, or flaky anywhere. A red pull request run fixed by the next commit is the normal development loop and is labelled in the pull request (CLAUDE.md), so it is not debt. The **failures by label** table counts the failures of the last 30 days by the label that counts.

### Durations

All percentiles are **nearest rank**: sort the n values and take the value at rank ⌈q/100 · n⌉, with no interpolation, so every reported value is a duration that really happened.

- **Per job**: `completed_at - started_at` of each job that passed or failed in the attempt it ran in. p50 and p95 over the last 30 days, and p95 over the 30 days before. `change = p95 recent / p95 previous - 1`, shown only when both windows have at least 10 samples.
- **Per platform e2e suite**: the sum of the test durations in that platform's JUnit, per record that read it. p50 and p95 over the last 30 days.
- **CI time (main)**: per main attempt, the first job's start to the last job's end, over the jobs that ran in that attempt. The summary strip shows p95 over the last 30 days; the trend chart shows p50 and p95 per day.
- **Time to first green per pull request**: from the creation of the pull request's first CI run to the end (last job's `completed_at`) of its first green attempt. Green means every job succeeded or was skipped. **Attempts** counts every run attempt of the pull request up to and including that one. The dashboard shows the median over the pull requests of the last 30 days, and every pull request.

### Parity, mutations and chaos

- **Parity per platform**: on the newest main run that has parity, the conclusion of each e2e job's own parity step ("Migration parity …") and of the `parity` job.
- **Mutation runs**: each `workflow_dispatch` run with `ios_mutation`, which is *caught* when the iOS UI test job failed (ADR 0012: a planted bug must fail the run).
- **Chaos**: the newest chaos run's experiment table (verdict, iterations passed, key numbers, failure lines); the run of scheduled (nightly) failures counted from the newest; and **CH-003's p95** per run, the one tracked chaos number (its bound is in ADR 0014).

### Quarantine

The entries of `test-plan/quarantine.yaml`:

`days left = expiry date - today` (UTC days). An entry is valid through its expiry day, as plan-check reads it.

Next to them, the tests that were flaky in their last 30 runs with no quarantine entry for their scenario and platform. A test without a scenario id (the R-11 audits) cannot be quarantined by plan-check and is listed as such.

## Alerts

The collector evaluates `metrics/alerts.yaml` after every update. Each alert keeps **one GitHub issue**, labelled `quality-alert` and found by a hidden marker with the alert's name (a renamed issue is still found):

- firing with no issue: the collector opens one;
- still firing: it updates the body (only if something changed);
- cleared: it comments and closes the issue;
- firing again after it cleared: it reopens the same issue with a comment.

An alert with fewer samples than its `min_samples` reports *not enough data*. It never fires, and it leaves an open issue as it is. `npm run metrics:alerts -- --dry-run` prints every value and the plan without calling GitHub.

**About the thresholds.** They are first values, not yet fitted to this repository's data. The GitHub API was not reachable while they were written, so no backfill had run (see "First collection"). Each one is set so that a single bad event never fires it and two do, and the numbers behind that are below. After the first backfill, run `npm run metrics:alerts -- --dry-run --data <history>`. It prints each metric's current value next to its threshold. A threshold that would fire on stable, labelled data is then moved in a pull request, with the numbers.

| alert | metric, window | fires when | the numbers behind it |
|---|---|---|---|
| `main-pass-rate` (high) | main pass rate, last 20 runs, at least 10 | `< 0.95` | One red first attempt in 20 is exactly 95 % and does not fire; two do. If each main run independently failed for an environment reason with probability 3 %, two or more in 20 would happen 12 % of the time (1 - 0.97²⁰ - 20 · 0.03 · 0.97¹⁹ = 0.12). At 10 % it would happen 61 % of the time. So a firing alert means about one main run in ten is red: the level at which "it's probably the runner" stops being an answer. |
| `test-flake-rate` (medium) | highest flake rate of any **test** (not job), last 30 runs, at least 20 runs of that test | `> 0.05` | One flaky run in 20 to 30 is 3.3 % to 5 % and does not fire; two flaky runs in 30 (6.7 %) do. Jobs are left out because a job's rate adds up the flakes of all its tests: the iOS UI test job flakes whenever any of its 20-odd tests does. The known iOS environment flakes (the audit timeout, FLAG-001 not ready) are tests, and if one of them flakes twice in 30 runs the alert is right to fire: quarantine it with an owner, or fix the environment. |
| `job-p95-regression` (medium) | largest rise of a job's p95, last 30 days against the 30 before, at least 10 runs in each | `> 0.5` | The slowest jobs run 30 to 45 minutes (ios-e2e and android-e2e, bounded by 45-minute timeouts, ADR 0009 and 0012). A 50 % rise of a 30-minute p95 is 45 minutes: the timeout, where the job starts failing rather than slowing. Normal drift (a few new tests in a phase) is well below that. This alert needs 40 or more days of history, so after a 90-day backfill of a younger repository it reports "not enough data" at first. |
| `unlabelled-failures` (medium) | age of the oldest unlabelled failure that is debt, last 90 days | `> 7` days | A week gives the next triage time to label a red main run. The first backfill may find unlabelled main failures older than that: the alert then fires once, with the list. The way to clear it is to label them in `labels.yaml`, which is the point. |
| `chaos-nightly` (high) | scheduled chaos runs failed in a row, at least 2 nightly runs | `>= 2` | The chaos suite is one iteration a night, and its experiments passed five out of five repeats on the dev machine (ADR 0014). If each night independently failed by bad luck with probability 5 %, two in a row would happen 0.25 % of the time. So two in a row is a finding, not noise. |
| `quarantine-expired` (high) | entries of `test-plan/quarantine.yaml` past their expiry day | `> 0` | plan-check already fails CI on an expired entry; this alert puts it in an issue with the owner. The file is empty today, so it starts at 0. |

### Threshold review after the first backfill (2026-12-22)

Data: the `metrics-data` branch as of 2026-12-22 06:47 UTC: 96 CI records (83 backfilled, 13 live) from 2026-12-14 on, and 14 chaos records. `npm run metrics:alerts -- --dry-run --data <checkout>` gives:

| alert | value now | samples | state | review |
|---|---|---|---|---|
| `main-pass-rate` | 0.80 (16 of 20) | 20 | firing | **Kept at 0.95.** The first backfill saw **0.85** (17 of 20). The 3 red first attempts were all iOS UI test environment failures: run 50178712469 (audit timeout, Code=-56), 50209846259 (control call to `:5900/up` timed out), 50736549859 (FLAG-001 "app ready … not within 20 s"). Since then, 50968665331 (2026-12-22) is a fourth: the iOS UI tests were cancelled after 900 s, and plan-check and parity failed as knock-ons. Three environment failures in 20 main runs is the "one run in ten is red" level the threshold is meant to flag, so the alert is right to fire. The fix belongs in the macOS runner setup, not in the threshold. |
| `test-flake-rate` | 0.033 | 30 | ok | **Kept at 0.05; not yet meaningful.** See below. |
| `job-p95-regression` | n/a | 0 | not enough data | **Kept.** The history starts on 2026-12-14, so the "30 days before" window is empty until 2027-01-13. Then it needs 10 runs of a job in each window. |
| `unlabelled-failures` | 0 days | 0 | ok | Kept. No unlabelled failure is on main or flaky. |
| `chaos-nightly` | 0 | 3 | ok | Kept. |
| `quarantine-expired` | 0 | 0 | ok | Kept (no entries). |

**Is "the backfill has no per-test results" true? Not as stated.** `src/collect.ts` keeps the JUnit of a platform for the attempt in which that platform's job last ran, while the artifact lasts (14 days). On this history, 44 of the 83 backfilled records hold test results, 1,995 of them. What a backfill cannot keep is the JUnit of an *earlier* attempt of a re-run: "re-run failed jobs" overwrote it. Of the 36 backfilled attempts in re-run runs, no earlier attempt has test results. So a test that failed in attempt 1 and passed in attempt 2 appears in the backfill as a pass. Its flake shows only at job level: the iOS UI test job is flaky in 5 of its last 30 runs.

The test flake rate itself is computed, with enough samples: 47 of 74 tests ran in 20 or more runs. Its value, 0.033, comes from 3 tests flaky once each, all in live records of 2026-12-22 (run 50968665331: `test_adBreakHasNoAccessibilityIssues`; run 50982736478: `test_FLAG_001_…`, `test_pollOpenHasNoAccessibilityIssues`). So the alert is not wrong. It undercounts every flake older than the live records, and becomes meaningful as live records replace backfilled ones in its 30-run window, about 30 CI runs after 2026-12-22.

## Grafana

Phase 8B ([ADR 0017](adr/0017-grafana-as-code.md)). The same numbers in Grafana OSS, from PostgreSQL, everything provisioned from files under `metrics/grafana`. The TypeScript code stays the only definition of each metric: the loader writes what `buildDashboard` computed, and the SQL only selects it.

**Run it** (PowerShell; any random strings as passwords, never committed):

```powershell
$env:METRICS_PG_PASSWORD = '<random>'; $env:METRICS_PG_READER_PASSWORD = '<random>'; $env:GRAFANA_ADMIN_PASSWORD = '<random>'
npm run metrics:grafana:up                                   # PostgreSQL 19.0 and Grafana 13.4.1, wait until healthy
npm run metrics:grafana:load                                 # demo data; or -- --data <metrics-data checkout>
# http://127.0.0.1:3300, user admin: Dashboards > Matchday quality
npm run metrics:grafana:test                                 # alert parity, dashboard queries, the reader's privileges
npm run metrics:grafana:mutations                            # the mutation proof (about 2.5 minutes)
npm run metrics:grafana:down                                 # stop and delete the data
```

**Alert rules from `alerts.yaml`.** `npm run metrics:grafana:generate` writes `provisioning/alerting/rules.yaml` (one rule per alert) and `dashboards/quality.json`.

- **Query.** Each rule reads its alert's value only when it has `min_samples` samples: `SELECT value FROM alert_metric WHERE alert = '<name>' AND value IS NOT NULL AND samples >= <min_samples>`.
- **Condition.** The math expression `$A <op> <threshold>`.
- **States.** No row is Grafana's NoData, the evaluator's "not enough data". Alerting is "firing", Normal is "ok", and a query error is Error, never "ok".
- **Drift check.** `npm run metrics:grafana:check` (also part of `npm test`) fails, with the file and line, when the committed files differ from what `alerts.yaml` generates.

**Alert parity.** Three fixtures (`metrics/src/grafana/fixtures.ts`) put every alert in one state: all firing; all ok, with each value on its threshold where it can be; all short of samples. For each fixture, the test:

1. loads it;
2. waits, with a 60-second deadline, until Grafana has evaluated every rule on the new rows;
3. requires the state Grafana's API reports to equal the TypeScript evaluator's.

Locally each fixture takes about 10 s (the rule group's interval). CI also runs the parity on the real `metrics-data` history.

**Mutation proof** (`npm run metrics:grafana:mutations`; local run on 2026-12-22, Grafana 13.4.1). Each mutation edits the generated rules file and must fail both checks:

| id | rule | mutation | drift check | alert parity |
|---|---|---|---|---|
| a | main-pass-rate | threshold 0.95 → 0.9 | fails (line 38) | fails: "firing" fixture, evaluator firing, Grafana ok |
| b | main-pass-rate | operator `<` → `<=` | fails (line 38) | fails: "ok" fixture, evaluator ok, Grafana firing |
| c | main-pass-rate | min_samples 10 → 9 | fails (line 29) | fails: "insufficient" fixture, evaluator insufficient, Grafana ok |
| d | test-flake-rate | threshold 0.05 → 0.1 | fails (line 75) | fails: "firing" fixture, evaluator firing, Grafana ok |
| e | job-p95-regression | operator `>` → `>=` | fails (line 112) | fails: "ok" fixture, evaluator ok, Grafana firing |
| f | unlabelled-failures | threshold 7 → 6 | fails (line 149) | fails: "ok" fixture, evaluator ok, Grafana firing |
| g | chaos-nightly | operator `>=` → `>` | fails (line 186) | fails: "firing" fixture, evaluator firing, Grafana ok |
| h | quarantine-expired | operator `>` → `>=` | fails (line 223) | fails: "ok" fixture, evaluator ok, Grafana firing |

All 8 caught by both checks.

**Tables** (`metrics/src/grafana/store.ts`): `load_info`, `alert_metric` (value, samples and the evaluator's status per alert), `daily_metric` (the rollups' daily series), `failure`, `flake`, `job_duration`. Grafana reads them as `grafana_reader`, which may only SELECT.

## Storage on the `metrics-data` branch

An orphan branch that holds data only:

- `records/ci/<day>/<run id>-<attempt>.json` and `records/chaos/<day>/...`: the raw records, kept **90 days**;
- `rollups/<day>.json`: one summary per UTC day, kept **730 days**;
- `meta.json` and `README.md`.

Each collection writes the rollup of every day that still has raw records before it prunes. Each update replaces the branch with **one new orphan commit** (force push), so the repository never keeps the branch's own past; `concurrency: metrics-data` means two collectors never write at once.

**Size.** Measured on the generated history (`metrics/src/demo.ts`), with the real suite's shape:

- A CI record is about 2.7 KB plus **160 bytes per test result**. A real attempt has about 70 scenario test results (tv-web about 26 with both overlay versions, android about 20, ios about 25 with the audits) and 11 jobs with their steps, so **about 12 KB of jobs and 11 KB of tests: about 23 KB**.
- At 15 run attempts a day (a busy day for this repository: 22 pull requests in its first 9 days), raw records are about **350 KB a day, about 31 MB for 90 days** at most, and git's zlib packs this JSON about 7:1 (measured: 9.0 KB to 1.3 KB), so **about 4.5 MB** in the repository.
- A rollup is about 1.2 to 2 KB: **about 1.5 MB for 730 days**.
- A chaos record is about 1.5 KB a night: **about 135 KB for 90 days**.

The page itself is one HTML file (127 KB on the 45-day demo history) plus `dashboard.json` (101 KB).

## Privacy

A record holds run ids, shas, branch names, pull request numbers, job and step names, test names, durations, and failure messages and log lines. Before anything is stored, the messages are redacted:

- GitHub tokens, JWTs and cloud keys;
- `Authorization` and bearer values;
- credentials in URLs (`user:password@`);
- secret-like query parameters (`sig`, `token`, ...);
- `password=` and `token:` pairs;
- ANSI codes, and absolute paths reduced to the file name.

Every message is cut to 300 to 500 characters. No person's name is stored, no IP address, no full log. The human labels name a GitHub handle (`who`). The page has no script, no external resource and no tracking.

## First collection (after this phase is merged)

The GitHub API was not called while this phase was built. The parts listed in [metrics/README.md](../metrics/README.md#verified-only-against-fakes) are proven only against fakes and fixtures. To run the first real collection:

1. **Merge** the phase to `main`: `metrics.yml` must be on the default branch for `workflow_run` and the schedule to start.
2. **Turn on Pages**: Settings > Pages > Build and deployment > Source: **GitHub Actions**. The first deployment creates the `github-pages` environment if it is missing.
3. **Backfill**: Actions > Metrics > Run workflow, branch `main`, tick **backfill**. Then read the `collect` job's summary:
   - "Record artifacts read" will be 0 the first time;
   - "Attempts rebuilt from the API" should be the number of CI and chaos attempts of the last 90 days;
   - if it says **Stopped early (request budget)**, run it again: recorded attempts are skipped, so each run continues where the last one stopped. The budget is 900 requests per run; the workflow token allows 1,000 an hour.
4. **Check the data**: the `metrics-data` branch exists, with `records/ci/...` and `meta.json`.
5. **Check the alerts**: the `alerts` job's summary lists every alert with its issue action. Open issues are under the `quality-alert` label.
6. **Check the page**: the `deploy` job links it in its environment URL (`https://<owner>.github.io/<repository>/`). The `site` job ran axe in Chrome on that exact page before the deploy.
7. **Fit the thresholds**: download the branch (or the `metrics-history-*` artifact), run `npm run metrics:alerts -- --dry-run --data <folder>`, compare each value with its threshold in the table above, and record the numbers in this file. Done on 2026-12-22: [Threshold review](#threshold-review-after-the-first-backfill-2026-12-22).
8. **Tighten the seeded labels**: replace the date windows in `metrics/labels.yaml` with the run ids the backfill shows.
9. **From then on**: every CI run uploads its record; the next collector run reads it.
