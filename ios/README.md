# ios

**Phases 4A, 4B and 4C: done** (the logic, the network layer, the app and its UI tests against the real stack). The iOS client of Matchday Live: a SwiftUI iPhone app (portrait) that follows [live-sim](../live-sim/README.md)'s match feed and [vote-service](../vote-service/README.md)'s live tallies like [tv-web](../tv-web/README.md) and [android](../android/README.md), with the same rules and the same test cases. Design decisions: [ADR 0010](../docs/adr/0010-ios-core-package.md) (the core package), [ADR 0011](../docs/adr/0011-ios-app.md) (the app, the network layer, XcodeGen, test hooks) and [ADR 0012](../docs/adr/0012-ios-ui-tests.md) (the UI tests, in-app hooks, xcresult to JUnit, mutation runs). Owned by the iOS team.

There is no Mac in this project: the app is built and tested only on GitHub's macOS runners ([ADR 0001](../docs/adr/0001-monorepo-and-native-clients.md)). So everything that can live outside Apple's SDKs does, and is proven on Linux (Docker on Windows, and a Linux CI job) first.

## Layout

| path | what it is | built and tested where |
| ---- | ---------- | ---------------------- |
| `Core/` | Swift package **MatchdayCore** (package name), two libraries. **MatchdayCore**: the logic, a port of `android/core` (ADR 0010). **MatchdayNet**: the real adapters for the core's protocols: `URLSessionHttpTransport`, `URLSessionLiveTransport` (URLSessionWebSocketTask), `QueueScheduler`, `QueueThread`, monotonic clock, secure random bytes. Foundation and Dispatch only. | Linux (Docker, CI `ios-core`) and macOS (CI `ios-app`) |
| `Core/Sources/MatchdayTestKit` | For the UI tests (a port of `android/testkit`): `StackClient` (live-sim and vote-service control), `NetSwitchClient`, `VirtualTimeline`, `StepLog`, `ConditionWait` (check once, then poll with the bound), and `SourceRules` (scenario test names, no fixed sleeps, elements found by identifier only). Foundation only. | Linux and the macOS runner |
| `Core/Sources/matchday-source-rules` | The command line of `SourceRules` (`npm run ios:ui:check`, CI `ios-core`). | Linux |
| `Core/Tests/MatchdayNetIntegrationTests`, `MatchdayTestKitIntegrationTests` | MatchdayNet and MatchdayTestKit against the real Compose stack and net-switch. | Linux, locally: `npm run ios:test:net` |
| `MatchdayLive/Sources/Model` | The app's platform-neutral code: `AppConfig` (launch configuration), `MatchViewModel` (`@Observable`, the main-actor bridge), `ScreenModel` (UiState to texts and ids), `PollFeedSplit` and `MatchScreenMetrics` (the small-screen rule), `TextSize` and `MatchScreenLayout` (what changes at accessibility text sizes, ADR 0011), `Palette` (Android's colours and the WCAG check), `AppWiring` (the real store), `TestHooks/` (debug only: `VoteHook`, the URLProtocol that records and holds votes; `InvariantRecorder`, the frame invariants, timelines and focus step of the 4C hooks). | Linux (through `MatchdayLive/Package.swift`) and the simulator |
| `MatchdayLive/Sources/App` | SwiftUI and Apple-only code: `MatchdayLiveApp`, `MatchScreen`, the score bar, player, poll panel, feed, banner and announcer views, `PollFeedLayout`, `DisplayLinkFrames` (CADisplayLink), debug only: `TestHooksControl` (Darwin notifications) and `TestHookElements` (`TestHookSampler`: a CADisplayLink that feeds the recorder each frame, and the `testhook-*` elements). | macOS runner only |
| `MatchdayLive/Tests/MatchdayLiveTests` | The app's unit tests (XCTest). | Linux and the simulator |
| `MatchdayLive/UITests` | **MatchdayLiveUITests** (XCUITest): one test per shared scenario that lists ios (`Scenarios/`), the R-11 audits, the session and wait helpers (`Support/`). `UITests-Info.plist` lets the runner call the local stack. | macOS runner only (CI `ios-e2e`); names and sleeps checked on Linux |
| `mutations/`, `scripts/apply-mutation.sh` | Eleven patches, each one known bug (f to k: overlay v2), the script CI uses to apply one, and `run-linux.sh` for the Linux side of f to k (below). | `--check` anywhere; the runs on CI |
| `MatchdayLive/Package.swift` | **Not the app's build.** Compiles `Sources/Model` as the module `MatchdayLive` and runs the app's unit tests on Linux with the same Swift 6.3.3 as Xcode 26.6. | Linux |
| `MatchdayLive/Info.plist`, `Info-Debug.plist` | Release has no ATS exception; Debug allows local networking only (`NSAllowsLocalNetworking`). | checked by tests on both |
| `project.yml` | XcodeGen spec: targets `MatchdayLive` (iOS 17.0, `org.matchday.live`), `MatchdayLiveTests` and `MatchdayLiveUITests`; schemes `MatchdayLive` (unit tests only) and `MatchdayLiveUITests` (UI tests only, serial). The `.xcodeproj` is generated and never committed. | Linux (`npm run ios:project:check`) and CI |
| `.swift-format`, `scripts/coverage-check.sh`, `run-swift.mjs` | Formatter config (defaults, line length 120), the 90 % line gate, the Docker runner for the npm scripts. | |

## Run it on Windows (PowerShell, Docker Desktop running)

```powershell
npm run ios:test            # both packages: Swift 6 mode, warnings are errors, coverage, JUnit, 90 % line gates
npm run ios:lint            # swift format lint --strict, both packages
npm run ios:format          # swift format --in-place
npm run ios:project:check   # XcodeGen 2.49.1 validates ios/project.yml and generates the project in the container
npm run ios:ui:check        # the UI tests' names against test-plan/scenarios, and no fixed sleeps in them
npm run compose:up          # then, in another terminal: npm run net-switch
npm run ios:test:net        # MatchdayNet and MatchdayTestKit against the stack and net-switch, through host.docker.internal
npm run compose:down        # and Ctrl+C in the net-switch terminal
sh ios/scripts/apply-mutation.sh --check                                   # every mutation patch still applies
npm run xcresult-to-junit -- convert tests.json reports/junit/ios/x.xml   # a saved xcresulttool JSON to JUnit, any OS
```

Everything runs in `swift:6.3.3` with the repo mounted at `/repo`. Builds go to the Docker volume `matchday-ios-build`, XcodeGen (built from source on the first `ios:project:check`, about 5 minutes) to `matchday-xcodegen`; `docker volume rm matchday-ios-build matchday-xcodegen` removes them. Reports: `reports/junit/ios-core/` (MatchdayCore and MatchdayNet), `reports/junit/ios-app-linux/` (the app's tests on Linux), `reports/junit/ios-net/` (integration). None is `reports/junit/ios/`, which plan-check reads for the simulator UI tests (CI `ios-e2e`). `ios:test:net` runs its tests one at a time (`--num-workers 1`): they share one stack.

**What only the macOS runner proves:** that `Sources/App` compiles (SwiftUI, UIKit, QuartzCore); the Xcode project as generated; the unit tests inside the app on the simulator; a connected WebSocket (URLSession WebSockets do not work on Linux: the image's libcurl has none, the task fails with `-1002`, which the adapter reports as 1006); that Apple's URLSession hands the vote hook the body the way the hook reads it (the same tests run on Linux, where corelibs hands it over too; on Apple platforms it usually arrives as an unopened `httpBodyStream`); the Release build without hooks; the UI tests (all of them: the services, the simulator, the hooks across processes, the audits); real VoiceOver focus, announcements, Dynamic Type and layout on a device size (VoiceOver itself is proven nowhere: the simulator has none).

## The app

One screen, portrait iPhone, the same as Android's: connection banner, score bar, the 16:9 player with the ad overlay, the poll panel (question, countdown, option buttons with live counts, vote status, results and the dismiss button) above the match feed, and a hidden `announcer`.

- **Rules from tv-web and Android:** the core decides everything; the ad overlay and the poll panel are never on screen together (R-01, also enforced in ScreenModel); the feed keeps at least one full row and the poll scrolls inside the rest (android phase 3D).
- **Accessibility:** every shared id is an `accessibilityIdentifier`; containers use `.accessibilityElement(children: .contain)` so children keep their ids (`ad-overlay` alone uses `.combine`). VoiceOver focus follows FocusPlan through `@AccessibilityFocusState` (first option when a poll opens, `poll-dismiss` when it closes, `feed-list` after dismiss); goals, a poll opening and the banner are queued (polite) announcements. Accessible names are the visible text; controls are at least 56 pt; Dynamic Type; colours meet WCAG AA. Up to xxxLarge the layout never changes; at the accessibility sizes the score bar stacks, long text wraps, the countdown or "Results" goes under the question, the player grows to fit the ad text, and the screen scrolls with the poll and the feed sharing one viewport (`MatchScreenLayout`). The poll panel is built once, in one ScrollView that scrolls only when short. VoiceOver's escape gesture is FOCUS-001's Back.
- **Launch configuration:** `-LIVE_URL`, `-VOTE_URL`, `-MEMBER` launch arguments or the `LIVE_URL`, `VOTE_URL`, `MEMBER` environment; defaults `http://127.0.0.1:5000`, `http://127.0.0.1:5100` (net-switch; the simulator shares the host's network) and `member-a`. An invalid value shows an error screen instead of starting.
- **Test hooks (debug builds, `-MATCHDAY_TEST_HOOKS`, ADR 0011 and 0012):** a URLProtocol records every vote request (Idempotency-Key, body, answer) and holds vote requests until released; an `InvariantRecorder` checks I1 (ad-overlay with poll-panel), I2 (focus lost once ready) and I3 (a duplicate feed row) on every display frame on the app's own screen model. The UI tests read them from 1 pt elements inside `app-root`: `testhook-violations` (`0`, or the count and the first violation), `testhook-focus` (the id VoiceOver focus is bound to), `testhook-votes` (JSON) and `testhook-frames` (JSON: the ad / poll, vote status and announcement timelines). They control the app with Darwin notifications (`org.matchday.live.testhooks.` + `hold-votes`, `release-votes`, `focus-next`, `focus-previous`, `escape`). Release builds contain none of it (CI checks the binary for every hook name).

## Tests

| target | tests | covers |
| ------ | ----- | ------ |
| `MatchdayCoreTests` | 182 | The core (phase 4A, below), and overlay v2 (phase 7B): the flag reader, v1 and v2 give the same UiState for 3,600 states, flips mid ad break and mid poll through the store. |
| `MatchdayNetTests` | 20 | Request building (method, body, JSON content type, Idempotency-Key), answer mapping (any status is an answer, no answer is a failure), the HTTP transport through a stub URLProtocol (completions on the core thread, no retries), the WebSocket adapter over a fake connection (arrival order on the core thread, binary ignored, 4001 passed on, 1006 for a drop, nothing after close), the real WebSocket task to a closed port (1006), the queue scheduler (deadline order, cancel wins, frames never synchronous). |
| `MatchdayTestKitTests` | 53 | The control clients against a fake sender (method, URL, JSON body, answers read, non-2xx and no answer thrown and logged, the 50-call log), the real sender to a closed port, net-switch, the virtual timeline, the step log, and the source rules (names, order: both suffixes, an ios scenario with no test, the sleep patterns, queries that also match labels, the command line), and ConditionWait (a condition that holds returns without polling; otherwise one poll with the same bound). Phase 7B: the parity trace model (`ParityTrace.swift`), load with flags, `tallyVersion`, and the `__overlay_v2` name rule (allowed only for a flag the scenario runs on ios, a twin required when `parity_platforms` lists ios). |
| `MatchdayNetIntegrationTests` | 4 on Linux | GET /polls and /time; a vote replayed with the same key (200, the first body, `Idempotent-Replay: true`, counted once); 409 `already_voted`; on Linux, the live socket reported as 1006. On Apple platforms instead: snapshot and events in seq order, resume with `since` and `run`, 1006 on `inject/disconnect`, 4001 on a new load. |
| `MatchdayTestKitIntegrationTests` | 4 | Load, wait-for-seq with min_run, a reversed-arrival advance in seq order, fail-next used up by a real vote (503, nothing stored), the other control calls, net-switch DOWN and UP. |
| `MatchdayLiveTests` | 87 on Linux | AppConfig (defaults, arguments, environment, precedence, every invalid value fails with its name), ScreenModel (port of android's, plus R-01 and id checks), the view model over a real store and fakes (states, voting, focus, Back, start/stop) and through the real adapters with frames from a background queue (the main-actor hop), the launch wiring, the palette's WCAG ratios, the small-screen split (iPhone SE size, twice the text size), the layout at each text size (default, up to xxxLarge, the five accessibility sizes; the player's height; the feed's row at accessibility5 on an iPhone SE), the poll panel built once, the vote hook (records, holds, releases, forwards failures, the votes JSON with answers and replays), the frame recorder (each invariant fires, ready, the timelines, the focus step), the Info.plists, no sleeps; overlay v2's screen model (the same model as v1 for 1,248 screens, its copy table) and the vote hook's request path. |

Coverage (phase 4C run): `Core/Sources` **98.57 % of lines** (2345 of 2379), `MatchdayLive/Sources/Model` **93.45 %** (542 of 580). Gates: 90 % of lines each.

Tests never sleep (CLAUDE.md rule 4): the core runs on `VirtualTime`; the network and app tests wait on XCTest expectations or the stack's own `wait-for-seq`; scans in both packages fail on `sleep`, `asyncAfter`, `Timer.` and similar in any test.

### MatchdayCore (phase 4A)

168 XCTest cases: the 159 of `android/core`, ported one by one with their risk ids, eight for what the port added, and VOTE-003 split into its two arrival orders. Eleven carry a shared scenario id with the iOS naming of [test-plan/FORMAT.md](../test-plan/FORMAT.md) (`test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a` / `__b`, `test_SYNC_002_…`, …); they test the core against fakes, so their JUnit stays out of plan-check. Mutation proof (each fault alone, restored byte for byte): a retry with a new Idempotency-Key, a reconnect without `since`, the poll panel during an ad break, the backoff cap at 50 s, and focus not moving to the first option were all caught (details in [ADR 0010](../docs/adr/0010-ios-core-package.md)).

### Consumer pacts (phase 5B)

MatchdayCore is a Pact consumer of live-sim and vote-service ([ADR 0013](../docs/adr/0013-contracts.md), [contracts/README.md](../contracts/README.md)). There is no maintained free Swift message-pact library that runs on Linux, so `MatchdayTestKit/PactWriter.swift` writes Pact V4 files itself (Foundation only): the same matchers as Pact JS and Pact JVM, keys and interactions sorted, two-space indent, LF; 16 unit tests in `PactWriterTests`. `MatchdayCoreTests/Pact` has one test per provider (one method each, because `--parallel` may run methods in separate processes): every message goes through the real decoders, `VoteClient`, `MatchStore` and the reducer, every HTTP call through `MatchApi` and `VoteFlow` against an in-process stand-in for Pact's mock server that checks the request; an interaction is recorded only when its assertions pass. They write `contracts/pacts/ios-live-sim.json` and `ios-vote-service.json`. `npm run ios:test:pacts` runs only them; `ios-core` fails when the committed files differ from what the tests wrote. Pact's own verifier checks the files in live-sim's and vote-service's builds.

## CI

- **`ios-core`** (`ubuntu-latest`, `swift:6.3.3` container): builds both packages, `swift format lint --strict`, MatchdayCore and MatchdayNet tests (integration target skipped) and the app model tests, two coverage gates; artifact `ios-core-reports`.
- **`ios-app`** (`macos-latest` = macos-26 arm64, Xcode 26.6 pinned with `DEVELOPER_DIR`, 40 minutes): prints `xcodebuild -version`, `swift --version` and the available simulators; installs XcodeGen 2.49.1 from the GitHub release asset `xcodegen.zip`, checked against the SHA-256 in the workflow and by `xcodegen --version` (`npm run ios:project:check` fails if its own pin and the workflow's differ); runs the package's unit tests on macOS; generates the project; `xcodebuild test` on `iPhone 17, iOS 26.5` with a result bundle and code coverage, through `xcbeautify` (raw log kept); builds Release for the generic simulator and checks it has no test hook and no ATS exception; uploads `ios-app-reports` (the `.xcresult` and the logs) always.

- **`ios-core`** also runs the UI tests' source rules (`matchday-source-rules names` and `sleeps`).
- **`ios-e2e`** (`macos-latest`, the same Xcode, XcodeGen and simulator pins, 45 minutes): installs and builds live-sim, vote-service, net-switch and the converter with npm; starts them as Node processes with the environment of `docker-compose.yml` and the Dockerfiles (control APIs on, manual clock, ports 4000 / 4100, a file vote store in a temp folder), bound to 127.0.0.1 (the simulator shares it), and net-switch (5000, 5100, control 5900); waits with curl's bounded retries (vote-service through its own wait-for-seq, so it follows live-sim) and prints the service logs if one never answers; generates the project; `xcodebuild build-for-testing` and `test-without-building` of the `MatchdayLiveUITests` scheme on `iPhone 17, iOS 26.5` (`-only-testing:MatchdayLiveUITests`, parallel testing off, no retries) with a result bundle. Then always: the raw `xcresulttool` JSON to `reports/ios-e2e/xcresult-json/`, the converter (`--strict`) to `reports/junit/ios/`, the services stopped, artifacts `junit-ios` (plan-check reads it) and `ios-failures` (the `.xcresult` with the failure attachments, the raw JSON, the xcodebuild logs, the service logs).
- **`plan-check`** needs `ios-e2e` too and reads `reports/junit/ios/`; ios is an active platform.

To debug a failed `ios-app` run: open `ios-app-reports`, read `xcodebuild-test.log` (raw compiler and test output) or open `MatchdayLive.xcresult` in Xcode. A failed `ios-e2e` run: open `ios-failures`; each failed test has, inside `MatchdayLiveUITests.xcresult`, a screenshot, `hierarchy.txt` (`app.debugDescription`), `hooks.txt` (the four hook values), `steps.txt` (the step log, also in `xcodebuild-test.log` as `MatchdayE2E` lines) and `control-calls.txt`; `services/*.log` are the three Node processes.

## UI tests (phase 4C)

| class | tests |
| ----- | ----- |
| `VoteTests` | `test_VOTE_001_memberVotesOnceAndTheVoteIsCountedOnce`, `test_VOTE_002_lostAnswerIsRetriedWithTheSameKeyAndCountedOnce`, `test_VOTE_004_voteArrivingAfterPollCloseIsNotCountedAndTheMemberIsTold`, `test_VOTE_005_pollOpenedDuringAdBreakStaysHiddenUntilTheAdEnds` |
| `Vote003Tests` | `test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a` (arrival `as_emitted`) and `__b` (`reversed_within_tick`) |
| `SyncTests` | `test_SYNC_001_…`, `test_SYNC_002_…`, `test_SYNC_003_…` |
| `FlagAndFocusTests` | `test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting`, `test_FOCUS_001_focusFollowsThePollAndIsNeverLost` |
| `R11AccessibilityTests` | `performAccessibilityAudit(for: .all)` on pre-match, ad break, poll open, results and reconnecting; any issue fails, named by id, label and audit type (excluded, each with its reason in the test and ADR 0012: `testhook-*` elements; the hidden 1 pt announcer's Dynamic Type and text-clipped issues; `connection-banner`'s "Label not human-readable", the shared scenario text) |

Each test (`MatchdayUITestCase`) loads its live-sim scenario (a new run, so vote-service starts with no votes), waits until vote-service follows the run, launches the app with `-MATCHDAY_TEST_HOOKS -LIVE_URL http://127.0.0.1:5000 -VOTE_URL http://127.0.0.1:5100 -MEMBER member-a`, waits for `app-root`, no banner and a real match period, then follows the scenario's steps: `advanceTo(t)` moves the virtual clock and waits on vote-service's wait-for-seq; every expect line is an assertion on shared ids, the hook elements or the control APIs. It ends by asserting `testhook-violations` is `0`. Each wait checks its condition once and returns at once if it holds (`ConditionWait`, MatchdayTestKit); otherwise it polls with an `XCTNSPredicateExpectation` whose bound (20 s, 30 s for a reconnect) only limits a hang; nothing sleeps and nothing retries. Elements are found by an `identifier == %@` predicate only: `matching(identifier:)` and query subscripts also match labels (`npm run ios:ui:check` rejects them).

**Steps not followed literally** (the closest honest thing):

- **Focus** is the focus the app bound VoiceOver to (`testhook-focus`), plus the first control in accessibility order and the announcer's text (as Android checks input focus, traversal order and its announcer): the simulator has no VoiceOver, so its own focus is not observable.
- **FOCUS-001 DOWN / UP / BACK** are the hook commands `focus-next`, `focus-previous` and `escape`: XCUITest cannot drive VoiceOver swipes or the two-finger Z, and tapping an option would vote. The app runs the same code VoiceOver would (its focus binding and `MatchStore.focusMoved`, the screen's escape action). OK on `poll-dismiss` is a tap.
- **"within one frame" and "never shows"** (VOTE-003, VOTE-005, VOTE-002, VOTE-004) are read from the app's frame timelines (`testhook-frames`), sampled every display frame in the app: XCUITest itself sees only snapshots.
- **SYNC-003**: XCUITest cannot see the socket (Android reads a wire tap), so after the duplicate the test advances to half time (t+2700000ms, past the scenario's last step) and waits for it: the duplicate, sent earlier on the same ordered socket, was handled by then.
- **VOTE-001 / 002 / 003** hold the vote request for a moment, as Android does, so "Vote sent" is observable as a condition before the answer.

**The first CI run** (Xcode 26.6, iPhone 17 simulator, iOS 26.5) compiled the UI tests with no warning and settled the list below: 1, 2, 3 (the value is reported), 5, 6 (the predicate is evaluated about once a second, so every wait took at least about 1.1 s; waits now check once first), 7, 8, 9 and 10 (the converter took the real JSON under `--strict`) work as written. Item 4 works and reported real findings (ADR 0012, decision 10). It also found a test bug (a query by identifier that matched a hook element's label) and an environment one (the first control call from a just-booted simulator got no answer).

**What only the macOS runner can prove** (the list written before the first run):

1. `@AccessibilityFocusState` with VoiceOver off: whether SwiftUI writes nil back (the hooks ignore nil, by design) and whether `onChange(of:)` still fires for our own writes.
2. Darwin notifications from the XCUITest runner to the app on the same simulator (`CFNotificationCenterPostNotification` in the runner, `CFNotificationCenterAddObserver` with a C callback in the app) and on which thread the callback runs (the app hops to the main queue).
3. The 1 pt hook elements: whether XCUITest finds them by identifier and reports `accessibilityValue` as `value` for a SwiftUI Text (the label carries the same text as a fallback).
4. `XCUIApplication.performAccessibilityAudit(for:_:)` and `XCUIAccessibilityAuditIssue` (`element`, `compactDescription`, `detailedDescription`). The handler only collects the issues (it may be `@Sendable` in the SDK, where reading a main-actor `XCUIElement` would not compile); they are judged after the audit, on the main actor. The audit may report real findings (the 1 pt announcer: text clipped, contrast, hit region).
5. `override func record(_ issue: XCTIssue)` with `issue.add(_:)` in a `@MainActor` subclass (Swift 5 mode), and `XCUIScreen.main.screenshot()` there.
6. `XCTNSPredicateExpectation` with a block predicate that queries XCUIElements, and its polling interval (it bounds how fast each wait notices).
7. `app.buttons.element(boundBy: 0)` as "the first control in accessibility order", and `descendants(matching: .any)` returning feed rows top to bottom.
8. ATS for the UI test runner calling `http://127.0.0.1` (`UITests-Info.plist` adds `NSAllowsLocalNetworking`, merged with `GENERATE_INFOPLIST_FILE`).
9. The CADisplayLink in `TestHookSampler` (an `NSObject` target with `@objc` on a `@MainActor` class), `@Observable` with `@ObservationIgnored`, and `#if DEBUG` around postfix modifiers (`.overlay`, `.onChange`) in MatchScreen.
10. The xcresulttool JSON itself: node names (`testFoo()`), durations ("1m 52s"?), where devices and repetitions appear, and the summary counts. The converter is strict and CI keeps the raw JSON, so a mismatch fails loudly with the node and the fixtures get corrected from the real file.

## Mutation runs

`ios/mutations/` holds five patches from phase 4C (a to e) and six for overlay v2 from phase 7B (f to k, [ADR 0015](../docs/adr/0015-overlay-migration-parity.md)); `sh ios/mutations/run-linux.sh` runs the Linux tests against f to k. The five 4C patches, each caught by the Linux unit tests already:

| id | bug | Linux unit tests that fail |
| -- | --- | -------------------------- |
| `a` | the poll panel is shown while the ad overlay is on (core and ScreenModel) | 4 (UiState, ScreenModel, MatchStore VOTE-005) |
| `b` | focus is not moved to the first option when the poll appears | 10 (FocusPlan, MatchStore VOTE-003 a/b, VOTE-005, FOCUS-001, the view model) |
| `c` | a retry creates a new Idempotency-Key | 3 (VoteFlow, MatchStore VOTE-002) |
| `d` | the client reconnects without `since` | 3 (LiveClient, including SYNC-002) |
| `e` | the `polls.enabled` flag is ignored | 3 (UiState, MatchStore FLAG-001 and R-06) |

**On CI (the UI tests against the mutant):** on GitHub, open **Actions**, choose the **CI** workflow, press **Run workflow**, pick the branch, type one id (`a` to `e`, or `f` to `k` for overlay v2) in **iOS mutation to apply**, and press **Run workflow**. Only `ios-e2e` runs; its summary names the mutation, and it is expected to **fail** (the UI tests that should catch it: a VOTE-003, VOTE-005 and I1; b FOCUS-001, VOTE-003, VOTE-005, FLAG-001; c VOTE-002; d SYNC-002; e FLAG-001). Five runs, one per id. A green mutation run means the UI tests missed a bug. GitHub offers **Run workflow** (and `gh workflow run ci.yml --ref <branch> -f ios_mutation=a`) only once the workflow with `workflow_dispatch` is on the default branch, so the first mutation runs are possible after this phase is merged to `main`; after that any branch can be picked. Locally: `sh ios/scripts/apply-mutation.sh <id>` (and `git apply -R` the same patch to undo it).

## Overlay v2 and migration parity (phase 7B)

The player overlay has two implementations behind the live-sim flag `overlay.v2` ([ADR 0015](../docs/adr/0015-overlay-migration-parity.md)): v1 and v2 (MatchdayCore `OverlayV2.swift`, Model `OverlayModelV2.swift`, App `OverlayV2Views.swift`). The flag is read on every state; the debug-only hook elements `testhook-overlay` and `testhook-clock` show the drawn version and the server time (Debug builds with `-MATCHDAY_TEST_HOOKS` only). The UI tests run VOTE-003 `__a`/`__b`, VOTE-005, FOCUS-001, FLAG-001 and PARITY-001 a second time as `test_<name>__overlay_v2` (flag on at load), and each run attaches a parity trace to the result bundle. In `ios-e2e`, next to the JUnit step, `xcresult-to-junit parity` writes them to `reports/parity/ios` and `npm run parity -- --platform ios` compares them (also on a mutation run); artifact `parity-ios`. The app code and the UI tests compile only on the macOS runner: the first CI run is their check.
