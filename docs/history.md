# Project history

How the project was built, phase by phase. The dates are the merge dates of the pull requests. The decisions are in [adr/](adr/).

| Phase | Merged | What it added | Read more |
|---|---|---|---|
| 0 | 2026-12-13 ([#1](https://github.com/AdderlyMH/matchday-live-qa/pull/1)) | Strategy, risk register, skeleton | [ADR 0001](adr/0001-monorepo-and-native-clients.md) |
| 1A | 2026-12-13 ([#2](https://github.com/AdderlyMH/matchday-live-qa/pull/2)) | live-sim: the match server with a virtual clock and a test control API | [ADR 0002](adr/0002-live-sim-stack.md) |
| 1B | 2026-12-13 ([#3](https://github.com/AdderlyMH/matchday-live-qa/pull/3)) | vote-service: idempotent voting, live tallies; Docker Compose and a smoke suite | [ADR 0003](adr/0003-vote-service-design.md) |
| 2A | 2026-12-14 ([#5](https://github.com/AdderlyMH/matchday-live-qa/pull/5)) | tv-web: the TV client with D-pad focus and live polls | [ADR 0004](adr/0004-tv-web-design.md) |
| 2B | 2026-12-14 ([#6](https://github.com/AdderlyMH/matchday-live-qa/pull/6)) | The shared test plan and plan-check | [ADR 0005](adr/0005-plan-check.md) |
| 2C | 2026-12-14 ([#7](https://github.com/AdderlyMH/matchday-live-qa/pull/7)) | tv-web end-to-end tests; plan-check on real reports in CI | [ADR 0006](adr/0006-e2e-harness.md) |
| 3A | 2026-12-14 ([#8](https://github.com/AdderlyMH/matchday-live-qa/pull/8)) | The Android client, a port of tv-web with its unit tests | [ADR 0007](adr/0007-android-client.md) |
| 3B | 2026-12-15 ([#9](https://github.com/AdderlyMH/matchday-live-qa/pull/9)) | Android instrumented tests, the frame recorder, the shared network switch | [ADR 0008](adr/0008-android-instrumented-harness.md) |
| 3C | 2026-12-15 ([#10](https://github.com/AdderlyMH/matchday-live-qa/pull/10)) | Android tests on an emulator in CI; one plan-check job for all platforms | [ADR 0009](adr/0009-android-ci-and-combined-plan-check.md) |
| 3D | 2026-12-16 ([#11](https://github.com/AdderlyMH/matchday-live-qa/pull/11)) | The Android layout on small screens | [ADR 0007](adr/0007-android-client.md), decision 12 |
| 4A | 2026-12-16 ([#12](https://github.com/AdderlyMH/matchday-live-qa/pull/12)) | The iOS core, tested on Linux | [ADR 0010](adr/0010-ios-core-package.md) |
| 4B | 2026-12-16 ([#13](https://github.com/AdderlyMH/matchday-live-qa/pull/13)) | The iOS app and its network layer, built on GitHub's macOS runner | [ADR 0011](adr/0011-ios-app.md) |
| 4C | 2026-12-17 ([#14](https://github.com/AdderlyMH/matchday-live-qa/pull/14)) | iOS UI tests and accessibility audits; iOS required by plan-check | [ADR 0012](adr/0012-ios-ui-tests.md) |
| 5A, 5B | 2026-12-17 ([#15](https://github.com/AdderlyMH/matchday-live-qa/pull/15), [#16](https://github.com/AdderlyMH/matchday-live-qa/pull/16)) | Contracts: generated schemas, AsyncAPI, compatibility rules, then pacts from every consumer | [ADR 0013](adr/0013-contracts.md) |
| 6A, 6B | 2026-12-17 and 18 ([#17](https://github.com/AdderlyMH/matchday-live-qa/pull/17), [#18](https://github.com/AdderlyMH/matchday-live-qa/pull/18)) | Chaos with test clients, then with the real tv-web and a wrong device clock | [ADR 0014](adr/0014-chaos-toxiproxy.md) |
| 7A, 7B | 2026-12-18 and 19 ([#19](https://github.com/AdderlyMH/matchday-live-qa/pull/19), [#20](https://github.com/AdderlyMH/matchday-live-qa/pull/20)) | The overlay rewrite and migration parity on tv-web, then on Android and iOS | [ADR 0015](adr/0015-overlay-migration-parity.md) |
| 8A | 2026-12-21 ([#26](https://github.com/AdderlyMH/matchday-live-qa/pull/26)) | Quality metrics, labels, alerts as issues, the dashboard | [ADR 0016](adr/0016-quality-metrics.md) |
| 8B | 2026-12-22 ([#29](https://github.com/AdderlyMH/matchday-live-qa/pull/29)) | Grafana as code with alert parity; three fixes from the first real history | [ADR 0017](adr/0017-grafana-as-code.md) |
| 9A | 2026-12-22 ([#30](https://github.com/AdderlyMH/matchday-live-qa/pull/30)) | The triage agent and its evaluation | [ADR 0018](adr/0018-triage-agent.md) |
| 9B | 2026-12-23 ([#34](https://github.com/AdderlyMH/matchday-live-qa/pull/34)) | The bug-to-tests agent and its evaluation; five test gaps closed | [ADR 0019](adr/0019-bug-to-tests-agent.md) |
| 10 | in progress | Final documentation: an audit of every claim, the README, [how to test a feature](how-to-test-a-feature.md), [findings](findings.md) | this page |

Between the phases, small pull requests fixed tests, added labels and diagnostics, and updated dependencies: [#22](https://github.com/AdderlyMH/matchday-live-qa/pull/22), [#23](https://github.com/AdderlyMH/matchday-live-qa/pull/23), [#24](https://github.com/AdderlyMH/matchday-live-qa/pull/24), [#28](https://github.com/AdderlyMH/matchday-live-qa/pull/28), [#32](https://github.com/AdderlyMH/matchday-live-qa/pull/32), [#33](https://github.com/AdderlyMH/matchday-live-qa/pull/33), [#35](https://github.com/AdderlyMH/matchday-live-qa/pull/35).

The ADRs and part READMEs name phases ("since phase 7B"). This table is the key to them. An ADR is a record of what was decided at the time; where something turned out differently, it carries a dated update.
