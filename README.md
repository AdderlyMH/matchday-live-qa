# matchday-live-qa

**Matchday Live** is an invented live-sports companion app, built to show senior test-engineering work. The app is small on purpose. **The tests are the product.**

## In 30 seconds

- A fake match server with a clock that tests control plays the show: goals, ad breaks, live polls.
- A TV web app, an Android app and an iOS app follow it, and members vote in the polls.
- Each live behaviour is written down **once** and tested on every platform it targets. CI fails when a must-have (P0) test is missing on one of them.
- Around that: contract tests, chaos tests, a safe way to replace old UI code, quality metrics with alerts, and two AI agents that were measured before anyone relied on them.

One person built it in twelve days (13 to 24 December 2026) with free services only. The code is laid out as if several teams owned it. Teams, clubs and brands are invented. AI wrote the plans, code and tests (Claude and Claude Code). I ran them, made the decisions and merged each change.

**[Live quality dashboard](https://adderlymh.github.io/matchday-live-qa/)** · [What the tests found](docs/findings.md) · [How to test a feature here](docs/how-to-test-a-feature.md) · [What is not tested](docs/not-tested.md)

![The TV app with a poll open](docs/img/tv-web-poll.png)

## Skills and where to see them

| Skill | What was built | Evidence |
|---|---|---|
| **One test plan on TV, iOS and Android** | 12 shared scenarios in YAML. A tool, plan-check, builds a scenario × platform table from the real test reports and fails CI when a P0 test is missing | [Scenarios](test-plan/README.md) · [plan-check](test-plan/plan-check/README.md) · one scenario, three tests: [TV](tv-web/e2e/scenarios/vote-001.e2e.ts), [Android](android/app/src/androidTest/kotlin/org/matchday/live/e2e/scenarios/VoteTests.kt), [iOS](ios/MatchdayLive/UITests/Scenarios/VoteTests.swift) |
| **Recreating live moments** | A match server with a virtual clock. A test can open a poll in the same tick an ad ends, swap the order in which messages arrive, repeat a message or drop every connection. No test sleeps | [live-sim](live-sim/README.md#how-a-test-recreates-a-moment) · [VOTE-003](test-plan/scenarios/VOTE-003.yaml) |
| **CI and flaky tests** | 12 required checks on every pull request, with a real Android emulator and iOS simulator. No automatic retries. Every attempt is recorded and failures are labelled product, test, environment or infra | [Workflow](.github/workflows/ci.yml) · [Flake policy](docs/test-strategy.md#flake-policy) · [Labels](metrics/labels.yaml) |
| **Safe migrations** | The player overlay was rewritten behind a flag on all three clients. The same scenarios run on the old and new version, and any difference that is not on an approved list fails | [Migration parity](test-plan/parity/README.md) · [ADR 0015](docs/adr/0015-overlay-migration-parity.md), with planted regressions on each platform, all caught |
| **Kill switches** | Polls can be turned off in the middle of a show without a release, even while a member's connection is down. The new overlay has its own switch | [FLAG-001](test-plan/scenarios/FLAG-001.yaml) · [PARITY-001](test-plan/scenarios/PARITY-001.yaml) · [CH-105](chaos/README.md#browser-experiments-6b) |
| **Contracts** | Schemas generated from the servers' own code, 7 consumer contracts (Pact) and a rule that says which change is breaking | [contracts](contracts/README.md) · [ADR 0013](docs/adr/0013-contracts.md) |
| **Chaos** | 14 experiments that break the network or restart a service: lost answers, cut messages, 1,000 votes over a slow link, a wrong device clock. Nightly | [chaos](chaos/README.md) · [ADR 0014](docs/adr/0014-chaos-toxiproxy.md) |
| **Quality metrics and alerts** | Pass rate, flake rate, durations and unlabelled failures from CI's own history. Alerts are code and open GitHub issues. The same rules run in Grafana, tested to give the same answer | [Metrics](docs/metrics.md) · [Alert rules](metrics/alerts.yaml) · [ADR 0017](docs/adr/0017-grafana-as-code.md) |
| **Turning a bug into tests** | An agent drafts tests from a bug report. A draft counts only if it passes on the fixed code and fails on the bug, in a sandbox. A person reviews it | [ADR 0019](docs/adr/0019-bug-to-tests-agent.md) · [The two adopted tests](tv-web/test/component/agent-made.test.tsx) |
| **Triage agent** | Suggests a label for a CI failure, with quotes from the log as evidence. Scored on 51 real failures against a bar set beforehand | [agents](agents/README.md) · [ADR 0018](docs/adr/0018-triage-agent.md) |

## What the tests really found

Six of the case studies in [docs/findings.md](docs/findings.md), each with its evidence:

- **A server restart could mix two matches.** After a restart, a client could carry on into another play-through and miss a goal, with nothing to tell it so. Chaos experiment CH-007 found it on its first run. Checking the fix showed that Android could not have read the new ids.
- **TV buttons had a spoken name that differed from the text on them**, which breaks voice control. The accessibility scenario found it.
- **On iOS, focus sat on a button that was already gone**, for one frame. A recorder that checks every frame found it.
- **iOS text was cut off at large text sizes.** The first accessibility audit reported 47 issues.
- **Some tests were wrong, not the app.** One iOS check was stricter than the shared rule and failed in 2 of 4 runs.
- **Some causes are still unknown**, such as why the iOS accessibility audit sometimes gives up. That is written down too.

## Honest limits

- **The main branch is often red at first.** On 24 December 2026, 10 of the last 20 runs on `main` failed on the first attempt. In 5 of them, macOS jobs were cancelled after 15 minutes without running a step. The other 5 were iOS environment failures. One of the 5 with cancelled jobs also had a real test bug, [on Android](docs/findings.md#17-the-same-strict-check-on-android). Three more runs had only the iOS build job cancelled, which the metric does not count as a failure. The [alert for it](https://github.com/AdderlyMH/matchday-live-qa/issues/27) is open, and so is the one for [flaky tests](https://github.com/AdderlyMH/matchday-live-qa/issues/31).
- **The triage agent failed its first two evaluations** (0.27 and 0.54 against a bar of 0.75) and passed the third (0.80). It has never recognised a failure caused by a bad test (0 of 3). It is a first hint only.
- **The bug-to-tests agent failed its first evaluation** (half of its tests were valid, the bar was 0.60). Most of that was a mistake in the checker, which was left as it is. It passed the second with 18 of 18, on a small and easy set of bugs.
- **There are no real users, no real video, no real devices and no real scale.** Simulators, an emulator and Chrome stand in for them.
- **Some planned things were not built:** time zone tests, background and foreground on phones, nightly runs of the full suites, a second Android version. [The full list](docs/not-tested.md#planned-earlier-not-built).
- **One person** wrote, reviewed and labelled everything.

## Quick start

You need Node 24, Docker Desktop (running) and Git. Commands are for PowerShell on Windows and also work in bash. Ports 4000 and 4100 must be free.

```powershell
git clone https://github.com/AdderlyMH/matchday-live-qa.git
cd matchday-live-qa
npm ci
npm test                                  # unit, component and contract tests: no Docker needed

npx puppeteer browsers install chrome     # once: the browser for the TV tests
npm run compose:up                        # the match server and the vote service, in Docker
npm run e2e                               # every TV scenario, with the old and the new overlay
npm run parity -- --platform tv-web       # compares the two
npm run compose:down
```

To look at the app, keep the stack up and follow [tv-web: run it](tv-web/README.md#run-it). Android needs an emulator ([android](android/README.md)). iOS runs only on GitHub's macOS runners, but its logic tests run in Docker: `npm run ios:test` ([ios](ios/README.md)).

## Find your way around

| Folder | What it is |
|---|---|
| [live-sim](live-sim/README.md), [vote-service](vote-service/README.md) | The match server and the vote counter (Node, TypeScript) |
| [tv-web](tv-web/README.md), [android](android/README.md), [ios](ios/README.md) | The three clients (React; Kotlin and Compose; Swift and SwiftUI) |
| [test-plan](test-plan/README.md) | Shared scenarios, plan-check, migration parity |
| [contracts](contracts/README.md), [chaos](chaos/README.md) | Contract tests and fault injection |
| [metrics](metrics/README.md), [agents](agents/README.md) | Quality metrics, and the two AI agents with their evaluations |
| [docs](docs/README.md) | [Test strategy](docs/test-strategy.md), [risks](docs/risk-register.md), decision records, [project history](docs/history.md) |
