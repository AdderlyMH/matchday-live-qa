# Findings: what the tests really found

Case studies from this project's own history. Each one names its evidence (a decision record, a label, a commit or a test) and says what stayed unexplained. Bugs that were planted on purpose to test the tests are not listed as findings. What they revealed about **gaps in the tests** is.

| # | Finding | Label | Found by | Explained? |
|---|---|---|---|---|
| [1](#1-a-restart-could-mix-two-matches) | A restart could mix two matches | product | Chaos | Yes |
| [2](#2-tv-buttons-had-the-wrong-spoken-name) | TV buttons had the wrong spoken name | product | Accessibility scenario | Yes |
| [3](#3-connected-was-shown-too-early) | "Connected" was shown too early | product | Browser tests | Yes |
| [4](#4-ios-focus-on-a-button-that-was-gone) | iOS focus on a button that was gone | product | Frame recorder | Yes |
| [5](#5-ios-text-cut-off-at-large-sizes) | iOS text cut off at large sizes | product | Accessibility audit | Partly |
| [6](#6-the-small-android-screen) | The small Android screen | test, then product | First CI run | Yes, one case open |
| [7](#7-an-ios-check-stricter-than-the-rule) | An iOS check stricter than the rule | test | CI, 2 of 4 runs | Yes |
| [8](#8-a-test-tapped-the-wrong-element) | A test tapped the wrong element | test | First iOS run | Yes |
| [9](#9-a-workaround-that-hid-a-bug) | A workaround that hid a bug | test | First macOS run | Yes |
| [10](#10-a-failed-test-that-broke-the-next-one) | A failed test that broke the next one | test | A mutation run | Yes |
| [11](#11-a-comparison-that-depended-on-timing) | A comparison that depended on timing | test | CI, 3 runs | Yes, 6 logs unread |
| [17](#17-the-same-strict-check-on-android) | The same strict check on Android | test | CI, 1 run | Yes, one detail open |
| [12](#12-the-emulator-that-waited-ten-seconds) | The emulator that waited ten seconds | environment | Repeated local runs | Mostly |
| [13](#13-the-accessibility-audit-that-gives-up) | The accessibility audit that gives up | environment | Metrics, 7 of 52 attempts | **No** |
| [14](#14-gaps-that-planted-bugs-revealed) | Gaps that planted bugs revealed | test gaps | Mutation runs | Yes |
| [15](#15-the-metrics-were-wrong-on-real-data) | The metrics were wrong on real data | — | The first real history | Yes |
| [16](#16-the-checker-was-wrong-not-the-agent) | The checker was wrong, not the agent | — | Reading a failed evaluation | Yes |

## Bugs in the product

### 1. A restart could mix two matches

- **What happened:** the match server numbered its runs 1, 2, 3 from each start. After a restart and a reload of the show, the new run could have the same number as the old one. A client that reconnected was told "carry on". It missed a goal and applied later events on top of an old state.
- **How it was found:** chaos experiment CH-007 restarts the server under a client. It failed on its first run, and in 8 of 8 runs until the fix.
- **Fix:** run numbers now come from the clock and only go up, across restarts too. The tests were written first.
- **A second bug behind it:** the new numbers have 13 digits. Android stored the number in 32 bits, so it could not have read any match state. Three tests failed first, then the type was widened. tv-web and iOS were tested as well and needed no change.
- **Evidence:** [ADR 0014](adr/0014-chaos-toxiproxy.md#finding-a-live-sim-restart-let-a-client-resume-into-another-play-through-ch-007-product-fixed), commit `9d40fe4`, [restart.test.ts](../live-sim/test/component/restart.test.ts), [CH-007](../chaos/experiments/CH-007-live-sim-restart.test.ts).
- **Unexplained:** nothing. It had been listed as a possible follow-up in [ADR 0003](adr/0003-vote-service-design.md). The experiment showed that an ordinary restart was enough to cause it.

### 2. TV buttons had the wrong spoken name

- **What happened:** a poll button showed "Ironvale Foxes 0", but assistive technology got "Vote for Ironvale Foxes, 0 votes". Someone using voice control says what they see, so the name must contain the visible text (WCAG 2.5.3).
- **How it was found:** AXE-001, which runs an accessibility check in a real browser.
- **Fix:** the extra label was removed, and the name now comes from the button's own content. Android and iOS follow the same rule.
- **Evidence:** commit `1a4fb88`, the R-11 test "an option button's accessible name contains its visible text" in [app.test.tsx](../tv-web/test/component/app.test.tsx), [ADR 0007](adr/0007-android-client.md) decision 10, [bugs.yaml](../agents/bug-tests/bugs.yaml) (`spoken-name`).
- **Unexplained:** the failing run itself was not kept. The finding is known from the commit, the test's name and the later notes.

### 3. "Connected" was shown too early

- **What happened:** opening the app in the middle of a match, the "Reconnecting" message disappeared one step before the score was drawn. For a moment it looked as if there was no match.
- **How it was found:** by the browser tests, while they were being written.
- **Fix:** the message now goes away in the same change that paints the first score.
- **Evidence:** commit `1a4fb88`, the R-02 test "the connection banner goes in the same commit that paints the first snapshot" in [app.test.tsx](../tv-web/test/component/app.test.tsx), [bugs.yaml](../agents/bug-tests/bugs.yaml) (`early-connected`).
- **Unexplained:** as in case 2, no failing run was kept.

### 4. iOS focus on a button that was gone

- **What happened:** after a member closed the poll results, the panel was gone for one frame while VoiceOver's focus was still on its close button.
- **How it was found:** a recorder inside the app checks every frame. FOCUS-001 failed on the second iOS run in CI.
- **Fix:** focus now moves in the same update that removes the button. The app was changed, not the recorder. The bug was first reproduced on Linux, without a Mac.
- **Evidence:** [ADR 0012](adr/0012-ios-ui-tests.md) decision 10 ("The second run"), [ADR 0011](adr/0011-ios-app.md) decision 9, commit `048c17a`, label `pr: 14` in [labels.yaml](../metrics/labels.yaml).
- **Unexplained:** nothing. Android's recorder reads focus in a way that cannot show this state, so its silence proves nothing there.

### 5. iOS text cut off at large sizes

- **What happened:** the first accessibility audit reported 47 issues. Team names, the match period, the ad text and the poll question were cut off at large text sizes, and the poll texts did not grow properly. Five of the 47 were excluded, each with a written reason.
- **Fix:** the layout changes at accessibility text sizes, and the poll panel is built only once. A second change kept one structure at every size, because the third run's issues could not be matched to any element.
- **Evidence:** [ADR 0012](adr/0012-ios-ui-tests.md) decision 10, commits `145fc14` and `87cdd21`, [AccessibleLayoutTests.swift](../ios/MatchdayLive/Tests/MatchdayLiveTests/AccessibleLayoutTests.swift).
- **Unexplained:** that third run also reported 8 contrast failures on the ad break, with no element named, on a very slow runner. At the time they could not be placed, and no cause was ever recorded.

### 6. The small Android screen

- **What happened:** SYNC-001 failed on its first CI run: an older event "never appeared". The app had received it. CI's emulator has a 320×640 screen, and with a poll open the feed had room for only one row, so the older row was never drawn.
- **Two answers:** the test was wrong to rely on what happens to be on screen, and it now scrolls. But a feed squeezed to a strip is also a real problem for a member with a small phone. The layout now always keeps one full row.
- **Evidence:** [ADR 0009](adr/0009-android-ci-and-combined-plan-check.md) decision 11, [ADR 0007](adr/0007-android-client.md) decision 12, commits `1ef2c16` and `06809e9`, [R11SmallScreenLayoutTest.kt](../android/app/src/androidTest/kotlin/org/matchday/live/e2e/R11SmallScreenLayoutTest.kt). Pictures: [before](img/android-small-before.png), [after](img/android-small-after.png).
- **Still open:** at twice the text size on that screen there is no room for the poll at all. This is known and not fixed.

## Bugs in the tests

### 7. An iOS check stricter than the rule

- **What happened:** VOTE-003 failed in 2 of 4 runs on macOS. The shared rule says the poll appears **within one frame** of the ad ending. The iOS test demanded the very same frame. Two messages of one tick can arrive a frame apart, and then the app is right and the test is wrong.
- **Fix:** the test checks the rule as written, and the recorder counts the frames in between. A Linux test replays the timing that CI had.
- **Evidence:** [PR #22](https://github.com/AdderlyMH/matchday-live-qa/pull/22), commit `9d11b74`, the VOTE-003 entry in [labels.yaml](../metrics/labels.yaml).
- **Left open then:** the pull request said that Android's check was still the strict version. Three days later it failed: [case 17](#17-the-same-strict-check-on-android).

### 8. A test tapped the wrong element

- **What happened:** FOCUS-001 waited for the poll panel to close, and it never did. The search for `poll-dismiss` also matched a hidden 1-point test element whose label was that same text, and the test tapped that one.
- **Fix:** tests find elements by identifier only, and a source check keeps it so.
- **Evidence:** [ADR 0012](adr/0012-ios-ui-tests.md) decision 10, commit `2ab0aad`, label `pr: 14` in [labels.yaml](../metrics/labels.yaml).
- **Unexplained:** nothing.

### 9. A workaround that hid a bug

- **What happened:** a debug-only hook records each vote the iOS app sends. On macOS it recorded an empty body. Earlier, on Linux, the same symptom had been put down to a platform difference, and the test had been split per platform. The real cause was in the hook: clearing one field also cleared the body.
- **Fix:** a test that failed on Linux first, then the fix. The split is gone.
- **Lesson, now a rule:** a platform split needs evidence.
- **Evidence:** [ADR 0011](adr/0011-ios-app.md) decision 4, commit `62ccd2c`, [VoteHookTests.swift](../ios/MatchdayLive/Tests/MatchdayLiveTests/VoteHookTests.swift).
- **Unexplained:** nothing.

### 10. A failed test that broke the next one

- **What happened:** a test can tell vote-service to fail the next vote. When a test failed before it voted, that order stayed active and hit the next, innocent test.
- **How it was found:** during planted-bug runs, VOTE-001 failed on the old overlay, which the planted bug did not touch.
- **Fix:** a new match run clears the order. The test came first.
- **Evidence:** [ADR 0015](adr/0015-overlay-migration-parity.md#also-fixed-in-7b-the-fail-next-leak-label-test-found-in-7a), commit `2574dd0`, [failures-and-restart.test.ts](../vote-service/test/component/failures-and-restart.test.ts).
- **Unexplained:** nothing.

### 11. A comparison that depended on timing

- **What happened:** the old and new TV overlay are compared step by step. While the network is down, the client keeps trying to reconnect, and each try was written into whichever step was open at that moment. The same behaviour could look different in the two runs.
- **Fix:** offline attempts no longer count as a difference. A real difference still fails. It was reproduced without a browser first.
- **Evidence:** [PR #35](https://github.com/AdderlyMH/matchday-live-qa/pull/35), commit `9c4d638`, [parity-offline.test.ts](../tv-web/test/e2e-harness/parity-offline.test.ts), labels for runs 51403292547, 51257546666 and 51166694602.
- **Unexplained:** run 51403292547 failed seven times in the same step, and only the seventh log was read. That the first six had the same cause is likely, not proven.

### 17. The same strict check on Android

- **What happened:** PARITY-001 failed on Android in CI. Frame 139 showed neither the ad nor the poll. The shared rule allows one such frame, but Android's check demanded the poll in the very frame the ad ended. It is the mistake of [case 7](#7-an-ios-check-stricter-than-the-rule), which was known to be left in Android.
- **Fix:** the check moved to a module that needs no device, where a unit test with that frame failed first. It now counts the frames with neither: one passes, two fail, and so do the ad and the poll together. PARITY-001 had a second strict check, on the whole show, which would have failed next. It follows the rule too.
- **Lesson:** when a check is wrong on one platform, fix it on all of them at once.
- **Evidence:** the entry for run 51620649464 in [labels.yaml](../metrics/labels.yaml), [AdToPollTest.kt](../android/testkit/src/test/kotlin/org/matchday/live/testkit/AdToPollTest.kt).
- **Unexplained:** the run's record names frame 139 but not the frame in which the poll came. That it was the next one is likely, not proven.

## Trouble in the environment

### 12. The emulator that waited ten seconds

- **What happened:** SYNC-002 took between 8 and 20 seconds on the local emulator. In every slow run, exactly one connection that was started while the network was down hung until its 10-second limit. No fast run had one.
- **Answer:** the app behaved as designed. The wait for the reconnect now has its own bound, calculated from those limits.
- **Evidence:** [ADR 0009](adr/0009-android-ci-and-combined-plan-check.md) decision 10.
- **Unexplained:** the emulator's network layer is blamed by elimination. Single connections from the emulator's shell were always refused quickly.

### 13. The accessibility audit that gives up

- **What happened:** Apple's audit sometimes stops with "Audit failed to complete in time": in 7 of 52 attempts. A re-run usually passes. It is the main reason the [flaky test alert](https://github.com/AdderlyMH/matchday-live-qa/issues/31) is open.
- **What is known:** in one run the app answered every second and the screen did not change, and the audit still gave up after 30 seconds. That points to the audit tool or the simulator, for that run. In another run something did pause for 8 seconds.
- **What was done:** nothing was skipped or excluded. Timing, app activity and runner load are now logged for each audit.
- **Evidence:** [ADR 0012](adr/0012-ios-ui-tests.md) decision 10, [PR #32](https://github.com/AdderlyMH/matchday-live-qa/pull/32), the issue #31 entry in [labels.yaml](../metrics/labels.yaml).
- **Unexplained: the cause.** Five of the seven timeouts have not been studied. The ad break screen is hit most, but it is also always the first audit of a run, so the two cannot be told apart.

**A related open case:** FOCUS-001 with the new overlay failed once on a very slow run (141 seconds instead of 16, run 51179462750, attempt 3). It is labelled environment, "likely, not proven", because the detailed results were overwritten. The triage agent had suggested product.

## Gaps in the safety net

### 14. Gaps that planted bugs revealed

Breaking the code on purpose showed what no test would have caught:

- **A poll shown during an ad.** A client that ignored the ad break passed every scenario, because the ad always ended in the same tick the poll opened. **VOTE-005** and its own timeline were added ([its notes](../test-plan/scenarios/VOTE-005.yaml)).
- **An optional field that disappeared.** vote-service could drop `final` from its last message, and neither the schema nor any consumer contract noticed. Now each server replays its own documented examples ([ADR 0013](adr/0013-contracts.md) decision 7).
- **A consumer without a contract.** vote-service itself reads live-sim's messages, and a renamed field broke it almost unnoticed. It has had its own contract since phase 5B ([ADR 0013](adr/0013-contracts.md#phase-5b-every-consumer-in-a-pact-appended-2026-12-17)).
- **Five sibling faults on tv-web** that no component test caught. Two tests came from the agent and three were written by hand ([ADR 0019](adr/0019-bug-to-tests-agent.md#what-was-adopted), commit `278ba3e`).

### 15. The metrics were wrong on real data

- **What happened:** the metrics passed all their tests with made-up data. The first real history showed three defects. 48 of 50 pull request records had no pull request number. Labels by test name missed failures that had no test report. And one failure was counted several times, because later jobs fail when an earlier one does.
- **Fix:** each was reproduced with records copied from the real history, then fixed.
- **Evidence:** [ADR 0017](adr/0017-grafana-as-code.md) decision 7, commit `6abedd4`, [backfill-fixes.test.ts](../metrics/test/unit/backfill-fixes.test.ts).
- **Still open:** in run 51179462750, attempts 4 to 9 of the iOS job were cancelled after 15 minutes, yet the history repeats attempt 3's failure for each of them. [PR #32](https://github.com/AdderlyMH/matchday-live-qa/pull/32) stopped this for new runs. The old records are still there. Since 24 December 2026 they carry labels.

### 16. The checker was wrong, not the agent

- **What happened:** the bug-to-tests agent failed its first evaluation, with 9 of 18 tests valid. Six of the nine rejected tests had only one problem: the checker refused an import that the instructions had told the agent to use.
- **What was done:** the result stays recorded as failed, and the checker was not changed after the fact. The instructions now describe the rule as it is applied. The second evaluation passed with 18 of 18.
- **Evidence:** [ADR 0019](adr/0019-bug-to-tests-agent.md#prompts-and-runs).
- **Unexplained:** how much the new instructions helped. The import rule alone can explain the gain on the bugs that were kept aside.
