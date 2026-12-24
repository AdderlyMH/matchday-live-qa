# How to test a feature here

From an idea about what can go wrong to tests on three platforms, a contract, a chaos experiment, a kill switch and a label for the day it fails. The worked example is **live polls**: a poll opens during a match, members vote, the poll closes. Every step links to the file that does it for polls.

Commands are for PowerShell, from the repository root, after `npm ci`.

| Step | You end up with | For polls |
|---|---|---|
| [1. Risk](#1-start-from-a-risk) | A row in the risk register | R-01, R-03, R-06 |
| [2. Scenario](#2-write-the-scenario-once) | One YAML file | VOTE-001, VOTE-003, VOTE-005 |
| [3. Moment](#3-make-the-moment-happen) | A timeline for the match server | `poll-during-ad-break.yaml` |
| [4. Ids](#4-agree-on-element-ids) | Element ids shared by all platforms | `poll-panel` |
| [5. Tests](#5-implement-it-on-each-platform) | One test per platform with the scenario id in its name | `VOTE-005` |
| [6. plan-check](#6-let-plan-check-prove-it) | Proof that no platform was forgotten | The matrix |
| [7. Contract](#7-pin-the-messages) | Proof that server and clients agree on the messages | 7 pacts |
| [8. Chaos](#8-break-the-network) | Proof that it holds on a bad network | CH-104 |
| [9. Flag](#9-give-it-a-way-out) | A way to turn it off mid-show | FLAG-001 |
| [10. Label](#10-when-a-test-fails-label-it) | A diagnosis for every failure | `labels.yaml` |
| [11. Bug](#11-turn-a-bug-into-tests) | A test for every bug | VOTE-005 again |

## 1. Start from a risk

Ask what would go wrong **live**, where nobody can repeat the moment. Write it in the [risk register](risk-register.md) with a likelihood, an impact and the platforms.

For polls:

- **R-01:** a poll opens in the same instant an ad break ends, and stays hidden behind the ad.
- **R-03:** the connection drops during a vote, and the vote is lost or counted twice.
- **R-06:** a broken poll cannot be switched off during the show.

If you decide not to test something, write that down too, in [not-tested.md](not-tested.md).

## 2. Write the scenario once

Create `test-plan/scenarios/<ID>.yaml`. The format is in [FORMAT.md](../test-plan/FORMAT.md). It says what a member does and sees, in words that fit every platform. This is part of [VOTE-005](../test-plan/scenarios/VOTE-005.yaml):

```yaml
id: VOTE-005
title: A poll that opens during an ad break stays hidden until the ad ends
priority: P0
risks: [R-01]
platforms: [tv-web, android, ios]
live_sim_scenario: poll-during-ad-break.yaml
steps:
  - at: t+0ms
    event: poll_open
    expect:
      - player-state shows "ad".
      - poll-panel is never present while ad-overlay is present.
  - at: t+5000ms
    event: ad_break_end
    expect:
      - poll-option--option-a has focus (on tv-web, D-pad focus; on mobile, accessibility focus).
```

- **The id** is a feature, a hyphen and three digits. It is never reused.
- **P0** means that CI fails if any listed platform has no test for it.
- **Times** are on the match server's clock, not on the wall clock.
- `order: both` runs a scenario twice, with messages that share a tick arriving in either order ([VOTE-003](../test-plan/scenarios/VOTE-003.yaml)).

Add the new scenario to the list in `test-plan/plan-check/test/unit/real-repo.test.ts`, which pins what was agreed, and to the table in [test-plan/README.md](../test-plan/README.md). Then check it:

```powershell
npm run plan-check -- --validate-only
```

## 3. Make the moment happen

Reuse a timeline in `live-sim/scenarios/` if one fits. Otherwise add one ([format](../live-sim/README.md#scenario-file-format)). [poll-during-ad-break.yaml](../live-sim/scenarios/poll-during-ad-break.yaml) exists because in every other timeline the ad ended in the same tick the poll opened, so one kind of bug could not show.

A test never sleeps. It moves the clock and then waits for a condition:

1. Load the timeline. This starts a new run.
2. Advance the clock to the step's time.
3. Wait until vote-service has applied the events (`wait-for-seq`).
4. Check the screen.

Test controls cover the rest: messages that arrive in reverse order, a repeated message, a dropped connection, a vote whose answer is lost ([how a test recreates a moment](../live-sim/README.md#how-a-test-recreates-a-moment), [vote-service](../vote-service/README.md)).

## 4. Agree on element ids

Tests find elements by the same id everywhere. Add a new id to [element-ids.md](../test-plan/element-ids.md) first.

| Platform | Where the id goes |
|---|---|
| TV web | `data-testid="poll-panel"` |
| Android | `Modifier.testTag("poll-panel")` |
| iOS | `.accessibilityIdentifier("poll-panel")` |

A repeated element ends in its own key, not its position: `poll-option--option-b`.

## 5. Implement it on each platform

First test the **rule** where it is cheap: a unit test with fake sockets and fake time. For polls the rule "is the panel visible?" is one pure function per platform, in `tv-web/src/app/view-model.ts`, `UiState.kt` and `UiState.swift`.

Then write the end-to-end test, with the scenario id in its name:

| Platform | Name | Example | Run it |
|---|---|---|---|
| TV web | `VOTE-001: …` | [vote-001.e2e.ts](../tv-web/e2e/scenarios/vote-001.e2e.ts) | `npm run compose:up`, then `npm run e2e` |
| Android | `VOTE_001_…` and `@Scenario("VOTE-001")` | [VoteTests.kt](../android/app/src/androidTest/kotlin/org/matchday/live/e2e/scenarios/VoteTests.kt) | Emulator, stack and `npm run net-switch`, then `npm run android:test:instrumented` ([steps](../android/README.md#instrumented-tests-phase-3b)) |
| iOS | `test_VOTE_001_…` | [VoteTests.swift](../ios/MatchdayLive/UITests/Scenarios/VoteTests.swift) | Only on GitHub's macOS runner. Names and sleeps are checked locally: `npm run ios:ui:check` |

Follow the scenario step by step, with the step's time in a comment. What the member sees is checked on screen. What really happened is checked **on the server**: VOTE-001 asks vote-service how many votes it counted and does not trust the word "Voted".

On every platform a recorder also watches each frame or page change during the test. It fails the test if the ad and the poll are ever on screen together, if focus is lost, or if a feed item shows twice.

**Prove that the test can fail.** Break the rule on purpose, see the test go red, and restore the code. VOTE-005 exists because such a planted bug passed every other scenario.

## 6. Let plan-check prove it

```powershell
npm run plan-check
```

It reads the test reports of all three platforms and prints a scenario × platform table. Locally, a platform you did not run has no report, and that is an error on purpose: a platform that did not run must not look green. In CI all three reports are there, and a missing P0 test blocks the merge.

plan-check cannot tell whether a test really does what the scenario says. That is what review is for.

## 7. Pin the messages

If the feature adds or changes a message:

1. Change the schema in the server's code, then run `npm run contracts:generate`.
2. Add an example to the AsyncAPI document in `contracts/asyncapi/` (or to `contracts/examples/http.yaml`).
3. In each client that reads the message, extend its pact test. For polls: [tv-web](../tv-web/test/contract/live-sim.pact.test.ts), [Android](../android/core/src/test/kotlin/org/matchday/live/core/pact/LiveSimPactTest.kt), and iOS in `ios/Core/Tests/MatchdayCoreTests/Pact`. The test feeds the message through the client's real code and writes down only the fields that client uses.
4. Run the checks, and commit the changed files in `contracts/pacts` together with the code:

```powershell
npm run contracts:check
npm run contracts:compat
npm test --workspace @matchday/contracts
```

`contracts:compat` says whether the change is breaking and which version number it needs. A contract covers the shape of a message, not its order or timing. Those stay with steps 5 and 8.

## 8. Break the network

End-to-end tests switch the network on and off. For anything subtler, write a chaos experiment in `chaos/experiments/`. State a hypothesis first. [CH-104](../chaos/experiments/CH-104-lost-vote-answer-ui.test.ts), for polls:

> A vote whose answer is lost after it was stored ends on "Voted", is counted once, and the retry used the same key.

```powershell
npm run compose:down        # the chaos stack uses the same ports
npm run chaos -- CH-104
```

Check the result against the server's own log. If the hypothesis turns out false, that is a finding: keep the experiment, label the failure, and fix the product. Rules: [chaos/README.md](../chaos/README.md#rules-for-experiments).

## 9. Give it a way out

A fix cannot ship in the middle of a match, so a live feature needs a kill switch.

- **Declare the flag** in the timeline (`flags:`). For polls it is `polls.enabled`.
- **Read it on every state change**, never only at start-up.
- **Test it like a feature.** [FLAG-001](../test-plan/scenarios/FLAG-001.yaml) turns polls off while one is open: the panel goes, focus lands somewhere visible, and OK sends no vote. [CH-105](../chaos/README.md#browser-experiments-6b) does it while the member's connection is down.

**Replacing old code** also goes behind a flag. List the flag in the scenario's `parity_flags`, and the scenario runs once with the old and once with the new version. `npm run parity` fails on any difference that is not in the approved list ([parity](../test-plan/parity/README.md)).

## 10. When a test fails, label it

Look at the evidence before you press "Re-run": the failure artifacts hold a screenshot, the recorder log and the control calls. Then choose one label:

| Label | It means | A real example |
|---|---|---|
| `product` | The app or a service is wrong | iOS focus stayed on a removed button |
| `test` | The test is wrong | iOS VOTE-003 was stricter than the scenario |
| `environment` | The machine, emulator or simulator was the problem | The simulator was still starting up |
| `infra` | CI or a download failed | Maven Central answered 429 |

Write it in [metrics/labels.yaml](../metrics/labels.yaml), as narrowly as you can:

```yaml
- run_id: 51257546666
  attempt: 1
  job: '^tv-web end to end'
  message: 'parity FAILED'
  label: test
  who: AdderlyMH
  note: The log showed the AXE-001 offline reconnect difference, fixed in PR #35.
  ref: 'https://github.com/AdderlyMH/matchday-live-qa/actions/runs/51257546666/attempts/1'
```

Say "likely" when you do not have proof, and say what is missing. Rules and the [triage agent](../agents/README.md) can suggest a label, but a person decides. An unlabelled failure on `main` raises an alert after 7 days.

Never skip a test or stretch a timeout to get green ([flake policy](test-strategy.md#flake-policy)).

## 11. Turn a bug into tests

1. **Reproduce it in a test first**, at the lowest level that shows it. The test must fail **because of the bug**.
2. **Fix the bug.** The same test now passes.
3. **Ask why nothing caught it.** Is a scenario missing? Then [write it](#2-write-the-scenario-once). This is how VOTE-005 was born.
4. **Look for siblings:** the same mistake in another place, such as the new overlay or another platform.
5. **Write the cause down** with its evidence, in the pull request or an ADR.

An agent can draft tests for a tv-web bug. Put what the member said in `report.md`, name the fixed source files, and add a patch that brings the bug back:

```powershell
npm run bugtests -- generate --report report.md --files tv-web/src/logic/vote-flow.ts --patch bug.patch
```

This is a dry run and costs nothing. With `--run` it makes one call on your own Claude plan, and it needs Docker. Each draft runs in a sandbox. It counts only if it passes three times on the fixed code and fails on the bug with a real assertion. Drafts land in `reports/bug-tests/` and never in a test suite.

**Review them like a stranger's code.** One draft passed every automatic check and still had three weaknesses, which were fixed before it was adopted ([ADR 0019](adr/0019-bug-to-tests-agent.md#what-was-adopted)).

## Before you open the pull request

```powershell
npm run lint
npm run typecheck
npm test
npm run plan-check -- --validate-only
```

Also run the end-to-end tests of the platform you changed, several times in a row. A test that is flaky on your machine will be flaky in CI.
