# plan-check

**Phase 2B: done; since phase 3C the full check runs in CI in its own job, `plan-check`**, on the tv-web and Android end-to-end reports ([ADR 0009](../../docs/adr/0009-android-ci-and-combined-plan-check.md)), and since phase 4C on the iOS UI test reports too (`reports/junit/ios/`, written from the `.xcresult` by [tools/xcresult-to-junit](../../tools/xcresult-to-junit/README.md); [ADR 0012](../../docs/adr/0012-ios-ui-tests.md)). Checks the shared test plan. It validates every scenario file in `test-plan/scenarios/` against [FORMAT.md](../FORMAT.md), reads the JUnit XML reports of the active platforms, builds a **scenario × platform matrix**, and fails CI when the plan is broken: an invalid scenario, a typo in a test's scenario id, a P0 scenario with no test on an active platform it lists, a platform that produced no reports, or a bad quarantine entry.

Owned by the QA lead (a role: one person built every part). Node 24, strict TypeScript, zod, `yaml`, `fast-xml-parser`, Jest. Design: [ADR 0005](../../docs/adr/0005-plan-check.md).

## Run it

From the repo root (PowerShell or any shell):

```powershell
npm run plan-check -- --validate-only   # scenarios, quarantine and config only: no reports needed (the CI node job)
npm run plan-check                      # full check against reports/junit/<platform>/*.xml
```

`npm run plan-check` builds the workspace, then runs `node test-plan/plan-check/dist/cli.js`.

| flag              | meaning                                                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `--validate-only` | Check scenario files, `quarantine.yaml` and the config only. Reads no reports; every active cell is `pending`, the others `planned` or `n/a`. |
| `--reports <dir>` | JUnit folder with one subfolder per platform. Default: `reports_dir` in the config (`reports/junit`).                                         |
| `--out <dir>`     | Where `matrix.json` and `matrix.md` go. Default: `reports/plan-check`.                                                                        |
| `--root <dir>`    | Repo root. Default: the current folder.                                                                                                       |
| `--help`          | Usage.                                                                                                                                        |

| exit code | meaning                                  |
| --------- | ---------------------------------------- |
| 0         | The plan holds. Warnings may be printed. |
| 1         | The plan is broken (see the errors).     |
| 2         | Bad arguments.                           |

## Inputs

| file                               | what plan-check takes from it                                                                            |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `test-plan/scenarios/*.yaml`       | The scenarios.                                                                                           |
| `test-plan/plan-check.config.yaml` | `active_platforms` (`[tv-web, android, ios]`) and `reports_dir`.                                         |
| `test-plan/quarantine.yaml`        | Quarantined scenario tests.                                                                              |
| `docs/risk-register.md`            | The risk ids `R-nn` a scenario may name (the table rows).                                                |
| `test-plan/element-ids.md`         | The shared element ids, for the typo warning.                                                            |
| `live-sim/scenarios/*.yaml`        | The files `live_sim_scenario` may name, and their poll ids (so `poll-1` is not taken for an element id). |
| `reports/junit/<platform>/*.xml`   | Test results, for the active platforms only. The platform is the folder name.                            |

## What fails, what warns

**Errors (exit 1):**

- A scenario file is invalid. Every error names the file and the field (`VOTE-001.yaml: steps[1].at: must be t+<n>ms…`). Rules: `id` is 2–6 capital letters, a hyphen and three digits, and equals the file name; ids are unique; `priority` is P0–P2; every risk exists in the risk register; `platforms` are among tv-web, android and ios; `live_sim_scenario` exists; `at` is `t+<n>ms` (`t-<n>ms` only for leading steps before the show starts) and steps are in time order; each step has exactly one of `event` (a live-sim event type) or `action` (see FORMAT.md, "Actions"); `expect` has at least one line; `order` is `as_listed` or `both`; `parity_flags` (optional) are flag names the live-sim scenario declares, each once; `planned` (optional) maps platforms that are not in `platforms` to the phase that brings them; no unknown fields.
- A test in a report names a scenario id that does not exist (a typo).
- A P0 scenario is missing on an active platform it lists. "Missing" includes skipped-only tests and, for `order: both`, only one of `[a]`/`[b]`.
- An active platform has no report files at all, or a report is not valid JUnit XML.
- A quarantine entry has no owner, no issue or no valid date, has expired, or names an unknown scenario; a P0 scenario is quarantined on every platform it lists.
- The config or an input file is missing or invalid.

**Warnings (exit 0):** a P1 or P2 scenario missing; a word in an expected result that looks like an element id but is not in element-ids.md; a test for a scenario on a platform its file does not list; an `order: both` test without its `[a]`/`[b]` suffix; a quarantine entry for a platform the scenario does not list; a parity run (` [overlay.v2]`, `__overlay_v2`) for a flag the scenario does not list in `parity_flags` (not counted); a default test with no parity counterpart when that flag has runs on the platform; a test on a platform the scenario has as `planned`.

A failed test is shown as `failed` in the matrix but is not a plan-check error: the job that ran the test already fails the build.

## The matrix

Printed as a table, and written to `reports/plan-check/matrix.md` (also appended to `$GITHUB_STEP_SUMMARY` in GitHub Actions) and `reports/plan-check/matrix.json`.

| cell            | meaning                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| ✅ passed       | Every test passed (`order: both`: `[a]` and `[b]` both passed).                                                                  |
| ❌ failed       | A test failed or errored.                                                                                                        |
| ⚠️ skipped-only | All tests skipped: counts as missing (a loophole).                                                                               |
| 🧊 quarantined  | A valid quarantine entry covers the cell; the detail keeps the underlying result.                                                |
| ⛔ missing      | No test (or an incomplete `[a]`/`[b]` pair) on an active platform.                                                               |
| 🗓️ planned      | Listed, but the platform is not active yet; or the scenario's `planned` field names it, with the phase (`planned for phase 7B`). |
| ⏳ pending      | `--validate-only`: reports not read.                                                                                             |
| ➖ n/a          | The scenario does not list the platform.                                                                                         |

**Parity runs** (phase 7, [FORMAT.md](../FORMAT.md#parity-runs)): a test whose name ends with the parity suffix of a flag in the scenario's `parity_flags` counts for the same scenario, next to the default runs. The cell passes only when both passed (`1 test; overlay.v2 run passed`, `[a] and [b] passed; overlay.v2 runs passed`); a failed parity run fails it (`overlay.v2 [b] failed`); parity runs alone are not an implementation (`no test (only overlay.v2 runs; the default run is required)`). That a parity run's trace equals the default run's is checked by `npm run parity` ([../parity/README.md](../parity/README.md)), not here. **`parity_platforms`** (phase 7B) makes the parity runs required on the listed platforms: a listed platform whose default runs have no parity run is `missing` (detail `overlay.v2 runs missing (parity_platforms lists android)`, an error for a P0), and a parity run on a platform the field leaves out is a warning (`parity-platform-not-listed`) and not counted. Without the field, parity runs stay optional (7A).

`matrix.json` has, per scenario, every cell's `status`, a `detail` (for example `only [a]; needs [a] and [b]`) and the names of the `tests` found, plus the problems and a summary with the exit code.

## Add a scenario

1. Pick the next free id for the feature (ids are never reused) and create `test-plan/scenarios/<ID>.yaml` in the format of [FORMAT.md](../FORMAT.md). Name only ids from [element-ids.md](../element-ids.md); add a new id there in the same PR.
2. Run `npm run plan-check -- --validate-only` and fix what it reports.
3. Implement it on every **active** platform it lists, with the id in the test name (`VOTE-006: …` on web, `VOTE_006_…` on Android, `test_VOTE_006_…` on iOS; `[a]`/`[b]` or `__a`/`__b` for `order: both`). A P0 scenario fails the full check until it is.
4. Update the agreed list in `test/unit/real-repo.test.ts`, which pins every scenario's id, priority, platforms and risks.

## Quarantine a test

Add an entry to `test-plan/quarantine.yaml` in a PR:

```yaml
- scenario: VOTE-002
  platform: tv-web
  owner: tv-web-team # who fixes it
  expires: 2027-01-31 # YYYY-MM-DD, UTC; valid through that day
  issue: https://github.com/<org>/<repo>/issues/123
```

The test keeps running and reporting; its cell shows 🧊 quarantined and does not fail plan-check. **It can still block the merge:** the platform's own test job does not read this file, so a quarantined test that fails still turns that required job red (not built). When the date passes, plan-check fails until the entry is removed (the test is fixed) or renewed (with a reason in the issue). A P0 scenario cannot be quarantined on every platform it lists.

## Tests

```powershell
npm test --workspace @matchday/plan-check
npm run test:ci --workspace @matchday/plan-check   # coverage threshold 85% lines and branches
```

Unit tests for the id rule, the JUnit reader, scenario validation (one case per rule), the config and quarantine rules, and the renderers and CLI. `test/fixtures/repo` is a small repo; `test/fixtures/junit-reports/<situation>/<platform>/*.xml` holds one folder per situation: all green, a P0 missing, a P1 missing, a typo id, `order: both` with only `[a]`, with `[b]` failed or with no suffix, a failed test, skipped-only, no report files, an empty folder, broken XML, a test on an unlisted platform, test names in every platform style, and (phase 7) parity runs all green, a failed parity run, parity runs only, and an unlisted flag, an incomplete set and a test on a planned platform; `test/fixtures/parity/scenarios` holds their scenario files. `test/fixtures/quarantine` holds valid, expiring, expired and broken entries. One test runs `--validate-only` on the real repo, so a broken scenario file fails the unit tests, and checks that plan-check's event types equal live-sim's. Reports: `reports/junit/plan-check/junit.xml`, `reports/coverage/plan-check/`.
