# docs

Last update: phase 10 (every claim checked against the code and the workflows).

**Start here:**

- [how-to-test-a-feature.md](how-to-test-a-feature.md): from a risk to tests on three platforms, with live polls as the example; turning a bug into tests.
- [findings.md](findings.md): what the tests really found, with the evidence and what stayed unexplained.
- [history.md](history.md): the project phase by phase.

**Reference:**

- [test-strategy.md](test-strategy.md): goals, quality bar, test layers, CI cadence, flake policy, shared test plan, agent checks.
- [risk-register.md](risk-register.md): risks for live features and how each one is tested.
- [not-tested.md](not-tested.md): what is deliberately out of scope, what the project does instead, and what was planned but not built.
- [metrics.md](metrics.md): the quality metrics: where the data comes from, every metric with its formula, the alerts and the numbers behind their thresholds, storage, privacy, the first collection.
- [adr/](adr/): architecture decision records.
  - [0001](adr/0001-monorepo-and-native-clients.md): monorepo with native Kotlin and Swift clients.
  - [0002](adr/0002-live-sim-stack.md): live-sim stack (npm workspaces, TypeScript, Fastify, zod, Jest with @swc/jest, ESLint).
  - [0003](adr/0003-vote-service-design.md): vote-service design (following live-sim, voting and idempotency rules, R-13 commit rule, file store, tally push, control API, Docker).
  - [0004](adr/0004-tv-web-design.md): tv-web design (logic outside React, same-origin proxy, poll config before poll_open, one batch per frame, reconnect rules, server clock, idempotent voting, D-pad focus model, overlay interface).
  - [0005](adr/0005-plan-check.md): plan-check (scenario validation, the id rule, active platforms and the planned status, statuses and exit rules, quarantine, outputs, validate-only in CI).
  - [0006](adr/0006-e2e-harness.md): tv-web end-to-end harness (shared stack and serial run, switchable proxy instead of browser offline mode, recorder invariants, failure artifacts, no retries).
  - [0007](adr/0007-android-client.md): Android client (port of tv-web, `:core` and `:app` modules, one thread, manual DI with a debug-only hook, debug-only cleartext, Back handling, accessibility naming rule).
  - [0008](adr/0008-android-instrumented-harness.md): Android instrumented test harness (the emulator reaches the host at 10.0.2.2, the shared net-switch tool, OkHttp interceptors for held and recorded votes, the frame recorder, the name rule and the two verify tasks, ACCESS_LOCAL_NETWORK, failure artifacts).
  - [0009](adr/0009-android-ci-and-combined-plan-check.md): Android instrumented tests in CI and one combined plan-check job (artifact names and overwrite, a missing report fails, the API 37.2 google_apis_ps16k emulator image, KVM, net-switch on the runner, no AVD cache yet, the SYNC-002 reconnect finding, what only CI proves).
  - [0010](adr/0010-ios-core-package.md): iOS core as a pure Swift package (MatchdayCore, a port of android/core), tested on Linux in the swift:6.3.3 image locally and in CI (Swift 6 language mode, iOS 17 target, transports and the scheduler as protocols, one thread and callbacks, test naming, JUnit in reports/junit/ios-core/, coverage and format gates, the no-Mac constraint and the 4B/4C plan).
  - [0011](adr/0011-ios-app.md): iOS app (MVVM with @Observable over the core, the main-actor bridge, MatchdayNet: URLSession adapters tested on Linux and why WebSockets are proven only on macOS, the app's model compiled and tested on Linux, XcodeGen and why the project is not committed, launch configuration, the Debug-only ATS exception, debug-only test hooks and their Darwin-notification control channel, accessibility focus and announcements, small screens, the ios-app CI job, why no Docker on macOS runners matters in 4C).
  - [0012](adr/0012-ios-ui-tests.md): iOS UI tests (live-sim, vote-service and net-switch as Node processes on the macOS runner, MatchdayTestKit, in-app hooks because XCUITest cannot see frames or VoiceOver focus, the Darwin-notification controls, xcresult to JUnit and its strictness, the naming rule and its check, the accessibility audits, failure attachments, the Swift 5 UI test target, mutation runs through workflow_dispatch, what differs from Android).
  - [0013](adr/0013-contracts.md): contracts (what a contract is here, schemas generated from zod, AsyncAPI and Pact roles, strict providers and loose consumers, the versioning rule, Pact's own verifier with messages from the real code, documented examples verified by the providers, the mutation table, the limits; 5B: the other consumers, Pact JVM, the iOS pact writer, the provider-state list, the Pact V4 schema check, the contracts CI job).
  - [0014](adr/0014-chaos-toxiproxy.md): chaos with Toxiproxy (why next to net-switch, the chaos Compose project, 6B: the real tv-web through the e2e harness entry point and the device clock skew, protocol-level test clients instead of the product clients, providers' strict schemas on the wire, the toxic guard, the experiments and their measured numbers, the CH-003 bound, the CH-007 finding, the nightly workflow, what chaos does not cover).
  - [0015](adr/0015-overlay-migration-parity.md): migration parity for the overlay rewrite (the flag and the kill switch, a parity trace instead of screenshots, steps and settling, the allowed-differences rule, plan-check's parity runs and planned platforms, PARITY-001, what a trace cannot see, the mutation table).
  - [0016](adr/0016-quality-metrics.md): quality metrics (a record per run attempt that never fails the run, a collector and the metrics-data history branch, the backfill and what it lacks, the flake rule, suspected and human labels, the static page and its accessibility checks, alerts as one issue each, the thin API adapter, privacy, what it cannot tell).
  - [0017](adr/0017-grafana-as-code.md): Grafana as code (one definition of each metric, provisioning generated from the alert rules with a drift check, alert parity against the real Grafana, the mutation proof, three fixes from the first real history).
  - [0018](adr/0018-triage-agent.md): the CI failure-triage agent (suggests only, evidence checked by code, the locked-down headless call, the golden set, the pass bar set before the first run).
  - [0019](adr/0019-bug-to-tests-agent.md): the bug-to-tests agent (proposes only, generated code runs in a sandbox without a network, when a test counts, eight bugs as patches, the pass bar set before the first run).

Per-part docs live next to the code:

- [live-sim/README.md](../live-sim/README.md): endpoints, env vars, scenario format, how a test recreates a live moment.
- [vote-service/README.md](../vote-service/README.md): endpoints, voting rules, tally messages, file store, running with and without Docker.
- [tv-web/README.md](../tv-web/README.md): running the TV client, query settings, D-pad keys, element ids, architecture, tests.
- [android/README.md](../android/README.md): building and testing the Android client on Windows, running it on the emulator, the instrumented tests (stack, net-switch, permissions, failure artifacts), intent extras, element ids, versions.
- [ios/README.md](../ios/README.md): the iOS client: layout (MatchdayCore, MatchdayNet, the app), what runs on Windows through Docker (tests, lint, the integration tests against the stack, the XcodeGen check) and what only the macOS runner proves, the test suites and coverage, the CI jobs, the UI tests (steps not followed literally, the uncertain APIs), the mutation runs and how to start them.
- [contracts/README.md](../contracts/README.md): the contracts: generated schemas, AsyncAPI documents, pacts, commands, what checks what; [VERSIONING.md](../contracts/VERSIONING.md): the compatibility rules and the version rule.
- [chaos/README.md](../chaos/README.md): the chaos experiments: running them, reading a result and labelling a failure, clearing leftover toxics, the experiment table, the protocol-level test clients.
- [metrics/README.md](../metrics/README.md): the metrics workspace: commands (the dashboard and the alerts on demo or real data), the rule files, the CI jobs, what is verified only against fakes.
- [agents/README.md](../agents/README.md): the AI agents: the CI failure-triage agent, its golden set and eval, the commands, the workflow; the bug-to-tests agent, its eval set and sandbox; what is not verified.
- [tools/net-switch/README.md](../tools/net-switch/README.md): the network switch: switchable proxies in front of live-sim and vote-service, its CLI and control API.
- [tools/xcresult-to-junit/README.md](../tools/xcresult-to-junit/README.md): the iOS UI test results (xcresulttool JSON) as JUnit for plan-check: commands, what it accepts, why it is strict.
- [tv-web/e2e/README.md](../tv-web/e2e/README.md): the end-to-end suite: running it (headless or visible), the harness, recorder invariants, the network switch, adding a scenario test, reading failure artifacts.
- [test-plan/README.md](../test-plan/README.md): the shared scenarios (VOTE, SYNC, FLAG, FOCUS, AXE) and how they are checked.
- [test-plan/FORMAT.md](../test-plan/FORMAT.md): the scenario format, actions, id rules, active platforms and quarantine.
- [test-plan/element-ids.md](../test-plan/element-ids.md): the shared element ids and what each one means.
- [test-plan/parity/README.md](../test-plan/parity/README.md): migration parity: running the comparer, the trace format, the allowed-differences rule.
- [test-plan/plan-check/README.md](../test-plan/plan-check/README.md): running plan-check, flags, exit codes, the matrix, adding a scenario, quarantining a test.
- [img/tv-web-poll.png](img/tv-web-poll.png): tv-web with a poll open (VOTE-003 moment, real stack).
- [img/android-poll.png](img/android-poll.png) and [img/android-results.png](img/android-results.png): the Android app on the Pixel_10_Pro emulator, poll open (focus on the first option) and results (focus on poll-dismiss), real stack.
