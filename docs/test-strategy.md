# Test strategy: Matchday Live

Matchday Live is an invented live-sports companion app. A match is played by **live-sim**, votes are counted by **vote-service**, and members follow along on three clients: **tv-web** (10-foot UI with D-pad), **android** and **ios**. Each part is owned by a separate team.

## Goals

1. Find live-timing bugs **before** a show: races between events, reconnects, duplicates, clock skew, kill switches.
2. Make each live behaviour testable **in the same way on every platform**, through one shared test plan.
3. Keep CI **trustworthy**: a green build means something, and a flaky test is treated as a defect, not as noise.
4. Make test results **readable by people outside QA**: every failure is labelled, and every P0 scenario shows its coverage per platform.
5. Use AI agents where they save time, and **measure them** before trusting them.

## Quality bar

> **A live moment happens once: no second airing, no patch mid-show.**

A goal, a poll or an ad break cannot be repeated for members who missed it, and a fix cannot ship in the middle of a match. So:

- Every live behaviour must be proven **before** the show, against a simulated show (live-sim with a virtual clock).
- Anything that can go wrong during a show must have a safe way out that needs no release: a **kill switch** that every client honours, tested like any other feature.
- A P0 scenario that is not tested on every platform it targets **blocks the merge**.

## Test layers per part

| Layer | live-sim | vote-service | tv-web | android | ios |
|---|---|---|---|---|---|
| **Unit** | Jest: scenario parser, virtual clock, flag store | Jest: tally, dedupe, poll state machine | Jest: reducers, focus model, formatters | JUnit: view models, reducers | XCTest: view models, reducers |
| **Component** | Jest + real HTTP/WebSocket server in-process | Jest + real HTTP server, in-memory store | Jest + React Testing Library | Compose UI tests | XCTest with SwiftUI previews/hosts |
| **End to end** | — (it is the driver) | via clients | Puppeteer against live-sim + vote-service in Docker | Espresso/Compose on emulator against live-sim | XCUITest on simulator (GitHub macOS runner) |
| **Contract** (phase 5) | Jest: Pact verification of every consumer pact (tv-web, vote-service, android, ios) and every documented example, from the real engine | Jest: the same, from the real stack; and a Pact consumer of live-sim through its real link and poll config source (5B) | Jest: Pact consumer tests through the real decoder, reducer and API (5A) | JUnit: Pact JVM consumer tests through the real decoders, clients and store (5B) | XCTest on Linux: consumer tests through the real decoders, clients and store, written with the MatchdayTestKit pact writer (5B) |
| **Chaos** (phase 6) | 6A: Toxiproxy between a protocol-level client and live-sim: resets, slices, cuts mid-message, restarts (CH-004, CH-005, CH-007); 6B: clock skew, flags | 6A: lost answers, late requests, a burst over a slow network, a restart (CH-001, CH-002, CH-003, CH-006) | 6B: the real tv-web in Chrome behind Toxiproxy: device clock skew, a slow sliced join, a cut between same-tick events, a lost vote answer, the kill switch while cut off (CH-100 to CH-106) | device skew: the shared offset logic and the no-wall-clock source rule only (not-tested.md) | device skew: the shared offset logic and the no-wall-clock source rule only (not-tested.md) |
| **Migration parity** (phase 7) | replays the same scenario; `POST /control/load` with `flags` starts a run with a flag on, no extra event | — | 7A: every e2e scenario twice (overlay v1, `[overlay.v2]`), a parity trace per step, `npm run parity` against `allowed-differences.yaml`; PARITY-001 flips the flag mid ad break; the same comparison in jsdom component tests | 7B: VOTE-003 [a]/[b], VOTE-005, FOCUS-001, FLAG-001, PARITY-001 twice (`__overlay_v2`), traces through TestStorage; JVM tests compare v1 and v2 screens | 7B: the same subset, traces as result attachments; Linux tests compare v1 and v2 screens |

End-to-end tests drive time with live-sim's **virtual clock** and its test control API. They never wait on wall-clock time.

**Contracts** (phases 5A and 5B, [ADR 0013](adr/0013-contracts.md)) are JSON Schemas generated from the providers' zod schemas, AsyncAPI documents for the two WebSocket channels, and the consumer pacts of tv-web, vote-service (as a consumer of live-sim), android and ios, all in `contracts/`. A drift test fails when a zod schema changes without `npm run contracts:generate`; `npm run contracts:compat` classifies each schema change (breaking, needs consumer check, compatible) and fails without the matching version bump; each provider verifies every consumer pact and every documented example from its real code path. Providers are strict (exactly what they send), consumers loose (only what they read). Each platform's tests rewrite its own pacts, and its CI job fails when they differ from the committed ones; the `contracts` job verifies all of them. A pact says what a client reads, not when: ordering and timing stay with the end-to-end and chaos tests.

**Chaos** (phase 6A, [ADR 0014](adr/0014-chaos-toxiproxy.md), [chaos/README.md](../chaos/README.md)) puts Toxiproxy between a client and the real live-sim and vote-service in Docker Compose, for faults no other layer can make: an answer lost after the commit, a request that arrives after the client gave up, a reset in the middle of a message, TCP data in tiny slices, 1,000 votes over a slow link, a service restarted under its clients. Each experiment states a hypothesis and checks the outcome against the services' own logs. In 6A the clients are protocol-level test clients, not the product clients: they check the protocols themselves and never heal a gap. In 6B the real tv-web runs in Chrome behind the same proxies, through the e2e harness's entry point (same sessions, the same recorder invariants I1-I4), with the device clock patched before the app loads for the skew experiments: what a member sees under the fault. tools/net-switch stays the end-to-end suites' deterministic on/off switch. A false hypothesis is a finding, kept as a failing experiment until it is fixed; bounds come from measured runs.

**Migration parity** (phase 7A, [ADR 0015](adr/0015-overlay-migration-parity.md), [test-plan/parity](../test-plan/parity/README.md)) means: when a part is rewritten (first case: the player overlay rewrite, behind the flag `overlay.v2`, with v1 as the default and the kill switch), the same scenarios run against the old and the new version, and the recorded visible states and outgoing requests must match. A scenario opts in with `parity_flags: [overlay.v2]` in its YAML, so the scenario files stay the source of truth; the e2e harness runs it a second time as `<title> [overlay.v2]` and records a **parity trace** per step of both runs: what a member could see and focus through shared ids (texts, order, accessibility attributes), announcements, the recorder invariants, and every request and WebSocket the client opened. The comparer fails on any difference not listed in `test-plan/parity/allowed-differences.yaml`, naming scenario, step and field, and on an allowed difference that no longer happens; each entry says what differs, why, and who approved it. plan-check counts a parity run as part of its scenario. PARITY-001 flips the flag mid ad break (R-06, R-01). A trace is not a screenshot: it cannot see pixels, animation or performance (not-tested.md). Phase 7B brings the rewrite and the same trace format to Android and iOS; because emulator and macOS minutes are the constraint, only VOTE-003 [a]/[b], VOTE-005, FOCUS-001, FLAG-001 and PARITY-001 run twice there (`parity_platforms` in the scenario file); the model-level comparison of v1 and v2 runs in the JVM and Linux unit tests on every pull request.

**Quality metrics** (phase 8A, [ADR 0016](adr/0016-quality-metrics.md), [metrics.md](metrics.md)) turn CI's own results into history: each CI and chaos run attempt records its jobs and its scenario tests, a collector keeps 90 days of records (and daily rollups for two years) on the `metrics-data` branch, and a static dashboard on GitHub Pages shows the pass rate per scenario and platform on main, flakes (failed and passed in attempts of one run or on the same commit), every failure with a suspected label from rules and a human label from `metrics/labels.yaml`, durations and time to green, parity, mutation and chaos health, and quarantine. Alerts in `metrics/alerts.yaml` keep one GitHub issue each. This is how the flake policy below is measured: retries are visible because every attempt is recorded, and an unlabelled red run on main counts as reliability debt.

## What runs when

| Trigger | What runs | Target time |
|---|---|---|
| **Every PR** | Lint and type checks for changed parts; unit and component tests for changed parts; contract checks (each platform's consumer pacts in its own job, with a stale-pact check; the `contracts` job: drift, compat against the base branch, pact files, verification of every pact by both providers); tv-web Puppeteer scenarios with both overlay versions and the migration parity comparer (phase 7A); Android P0 scenarios on one emulator; iOS P0 scenarios on the macOS runner when `ios/` or shared contracts change; **plan-check** | under 20 min |
| **Nightly** (`main`) | All unit, component and end-to-end tests on every platform (P0–P2); chaos experiments (`.github/workflows/chaos.yml`, 03:37 UTC; also on a pull request that changes the chaos suite); burst-of-votes load; extra Android API levels; flake report and metrics | under 2 h |
| **By hand or by PR label** | AI agent workflows (phase 9); the full iOS suite on a PR | — |

The iOS suite runs only on GitHub's macOS runners, which cost more minutes, so it is meant to be limited on PRs to changes that can affect it. Until that path filter exists (it is a decision to revisit), `ios-app` and `ios-e2e` run on every PR and push to `main`, and plan-check requires the iOS P0 scenarios like the others (phase 4C). Mutation runs of the iOS UI tests start by hand (`workflow_dispatch`, ios/README.md).

## Flake policy

- **Retries are visible.** A test may be retried at most once, in CI only, and every retry is written to the report and counted in metrics. A retry is never hidden inside a helper.
- **A flaky pass is a failure signal.** A test that failed and then passed on retry marks the job **yellow**: the PR may merge, but a flake issue is opened automatically with both runs attached.
- **Every failure is labelled** `product`, `test`, `environment` or `infra` once it has been triaged: in `metrics/labels.yaml` or in its PR. Rules in `metrics/classification.yaml` suggest a label (never `product`); a human decides. Unlabelled failures on main are counted as reliability debt on the dashboard and raise an alert after 7 days (phase 8A).
- **Quarantine needs an owner and an expiry date.** A quarantined test keeps running and reporting, but it does not block merges. A quarantine entry without an owner or with a past expiry date fails CI. A P0 scenario cannot be quarantined on every platform at once.
- **No fixed sleeps.** Tests wait on conditions: the virtual clock, explicit waits, Espresso idling resources, XCUITest expectations.
- **Never loosen to get green.** Skipping, disabling, widening timeouts without a reason or weakening an assertion needs a linked issue and a reviewer's approval.

## The shared test plan

Live behaviour is described **once**, in a platform-neutral YAML scenario under `test-plan/scenarios/`. See [test-plan/FORMAT.md](../test-plan/FORMAT.md).

1. Each scenario has an id (for example `VOTE-003`), a priority (P0–P2), the risks it covers, the platforms it targets, and the live-sim scenario file that plays it.
2. Each platform implements the scenario as a test that **carries the scenario id** in its name (Jest/Puppeteer title prefix, Android test name prefix or annotation, iOS test method prefix).
3. UI elements use **one shared id** across platforms: `data-testid` on web, `testTag` in Compose, `accessibilityIdentifier` on iOS.
4. **plan-check** reads all scenario files and all JUnit XML reports and builds a scenario × platform matrix (implemented, passed, failed, quarantined, missing). It **fails CI when a P0 scenario is missing on any platform it lists**, and it publishes the matrix as a job summary.

## How AI agents are checked

Agents (phase 9) do things like triage failures, draft tests for bugs and fill in missing platform tests. They are treated as untrusted contributors:

- **Labelled evaluation sets.** Each agent is scored against a fixed set of past cases with known answers (for example, past CI failures already labelled product/test/environment/infra). Its pass bar is fixed in an ADR before the first run, and a changed prompt or model needs a new eval. The triage agent (phase 9A): [ADR 0018](adr/0018-triage-agent.md), [agents/README.md](../agents/README.md).
- **Generated tests must prove themselves.** A test written for a bug must **fail on the buggy code and pass on the fix**. A test that passes on both is rejected. The bug-to-tests agent (phase 9B, [ADR 0019](adr/0019-bug-to-tests-agent.md)) checks both in a Docker sandbox without a network, and asks for three passes on the fix and a failed assertion on the bug.
- **Human review through PRs.** Agents never push to `main`. Agent output that changes files arrives as a PR, labelled as agent-made, and is reviewed like any other change. The triage agent changes no file: it writes suggestions to a job summary, and a person writes the label.
- **Limited triggers.** Agents run only when triggered by hand or by a PR label, on a subscription token, because of plan limits.

## Related documents

- [risk-register.md](risk-register.md)
- [not-tested.md](not-tested.md)
- [adr/0001-monorepo-and-native-clients.md](adr/0001-monorepo-and-native-clients.md)
