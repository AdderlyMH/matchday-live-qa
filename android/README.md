# android

**Phases 3A, 3B and 3C: done.** The Android client of Matchday Live: a Kotlin and Jetpack Compose phone app (portrait) that follows [live-sim](../live-sim/README.md)'s match feed and [vote-service](../vote-service/README.md)'s live tallies, shows the score, the player with its ad break, live polls and the match feed, and sends votes safely across reconnects. It is a **port of [tv-web](../tv-web/README.md)**: the same rules, the same test cases. Design decisions: [ADR 0007](../docs/adr/0007-android-client.md); instrumented test harness: [ADR 0008](../docs/adr/0008-android-instrumented-harness.md). In CI since phase 3C: [ADR 0009](../docs/adr/0009-android-ci-and-combined-plan-check.md).

Owned by the Android team (a role: one person built every part). A standalone Gradle project (not an npm workspace).

![Android with a poll open](../docs/img/android-poll.png)

## Modules

| module  | what it is |
| ------- | ---------- |
| `:core` | Plain Kotlin (JVM), no Android classes: `Messages` (kotlinx.serialization, loose parsing, R-08), `LiveClient` (resume with `since`/`run`, 4001, dedupe, ordering, 2000 ms gap timeout, one batch per frame), `VoteClient`, `GameState` (pure reducer), `ServerClock` (server time, never the device clock, R-05), `VoteFlow` (one Idempotency-Key per poll, retries, 409 cases), `UiState` (what is visible), `FocusPlan` (focus target after each change), `ElementIds`, `MatchApi`, `MatchStore` (wires it all). I/O behind `LiveTransport`, `HttpTransport`, `Scheduler`, `FrameClock`, `MonotonicClock`. |
| `:testkit` | Plain Kotlin (JVM) for the instrumented harness: `StackClient` (control APIs), `NetSwitchClient`, `VirtualTimeline`, `FrameInvariants`, `AdToPoll` (the poll within one frame of the ad ending), and the source rules behind `verifyScenarioNames` and `verifyNoFixedSleeps`, all unit-tested. |
| `:app`  | Package `org.matchday.live`: `MainActivity`, `MatchViewModel`, OkHttp transports, `AppGraph` (manual DI), `AppConfig` (defaults and intent extras), `ScreenModel` (texts and ids) and the Compose screen `MatchScreen`. |

## Build and test on Windows

From `android/` in PowerShell (JDK 17 or newer as `JAVA_HOME`; tested with JDK 25 locally and Temurin 21 in CI). Create `local.properties` once (git-ignored): `sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk`.

```powershell
.\gradlew.bat spotlessCheck lint test jacocoTestCoverageVerification assembleDebug   # what CI runs
.\gradlew.bat :core:test          # the core suites only
.\gradlew.bat spotlessApply       # fix formatting (ktlint)
```

From the repo root: `npm run android:test` and `npm run android:build` (they pick `gradlew.bat` or `./gradlew`).

Reports: `core/build/reports/jacoco/test/html/` (coverage, gate 85 % lines and branches), `*/build/reports/lint-results*.html`, `*/build/test-results/`. CI copies the JUnit XML to `reports/junit/android-unit/` (plan-check does not read it: the scenario tests write to `reports/junit/android/`).

## Run on the emulator

```powershell
npm run compose:up                                              # live-sim :4000, vote-service :4100
& "$env:LOCALAPPDATA\Android\Sdk\emulator\emulator.exe" -avd Pixel_10_Pro
adb wait-for-device; adb shell getprop sys.boot_completed       # repeat until 1
.\gradlew.bat installDebug
adb shell pm grant org.matchday.live android.permission.ACCESS_LOCAL_NETWORK   # Android 17: needed to reach 10.0.2.2
adb shell am start -n org.matchday.live/.MainActivity
```

Then drive the show from PowerShell with the control API, as in [tv-web's README](../tv-web/README.md#run-it) (load `vote-003-poll-on-ad-break-end`, advance 0, tap an option, advance 30000).

## Instrumented tests (phase 3B)

One test per shared scenario that lists android (twelve tests for eleven scenarios: VOTE-003 runs `__a` and `__b`), plus a second run with overlay v2 (`__overlay_v2`) of VOTE-003 `__a`/`__b`, VOTE-005, FOCUS-001, FLAG-001 and PARITY-001 (phase 7B, below: 19 scenario tests), plus the frame recorder self-test, the R-11 accessibility checks and the R-11 small-screen layout checks, run on the emulator against the real Compose stack. From the repo root, in PowerShell:

```powershell
npm run compose:up                                  # live-sim :4000, vote-service :4100
npm run net-switch                                  # second terminal: proxies :5000 and :5100, control :5900
& "$env:LOCALAPPDATA\Android\Sdk\emulator\emulator.exe" -avd Pixel_10_Pro   # or start it from Android Studio
adb wait-for-device
npm run android:test:instrumented                   # animations off, connectedDebugAndroidTest, reports
npm run android:test:instrumented -- "-Pandroid.testInstrumentationRunnerArguments.class=org.matchday.live.e2e.scenarios.Vote003Test"
npm run compose:down                                # and Ctrl+C in the net-switch terminal
```

The script turns the three animation scales off (and back on afterwards, also on failure), runs `gradlew connectedDebugAndroidTest`, copies the JUnit XML from `app/build/outputs/androidTest-results/connected/debug/` to `reports/junit/android/` (plan-check reads it) and the failure artifacts to `reports/android/failures/<method name>/`: `screenshot.png`, `hierarchy.xml` (UI Automator dump), `logcat.txt`, `error.txt`, `control-calls.txt`, `frames.txt` (recorder states and violations) and `votes.txt`. No retries.

- **The stack:** the emulator reaches the host's 127.0.0.1 as 10.0.2.2. The app talks to the net-switch proxies (extras `live_url=http://10.0.2.2:5000`, `vote_url=http://10.0.2.2:5100`); the tests call the control APIs directly on :4000 and :4100 and cut the member's network through `http://10.0.2.2:5900` ([tools/net-switch](../tools/net-switch/README.md)).
- **Permission:** Android 17 blocks apps from private addresses such as 10.0.2.2 without `ACCESS_LOCAL_NETWORK`. The debug build requests it and every test grants it with `GrantPermissionRule`.
- **Names:** `VOTE_003_pollOpensExactlyAsAdBreakEnds__a` with `@Scenario("VOTE-003")` (test-plan/FORMAT.md). `gradlew verifyScenarioNames verifyNoFixedSleeps` (also part of `check`) enforce the name rule and ban `Thread.sleep`, `SystemClock.sleep` and `delay(`.
- **Waits:** `composeRule.waitUntil` on a condition (20 s only bounds a hang), vote-service `wait-for-seq` after every clock advance, and the wire tap (a WebSocket message reached the app).
- **Invariants:** a frame recorder checks every frame of every test: never the ad overlay and the poll panel together, never no focus once ready, never a duplicate feed item, no uncaught exception.
- **Harness** (`app/src/androidTest/.../e2e/harness`): `MatchdayRule` (permission, Compose rule, artifacts, session start and cleanup), `FrameRecorder`, `VoteTraffic` (records vote attempts, holds vote requests), `WireTap`, `FailureArtifacts`, `Ui`. Debug hooks in the app: `AppGraphs.override` (OkHttp interceptors, `liveMessageTap`).

### Small screens (phase 3D)

`R11SmallScreenLayoutTest` (R-11) runs on the CI emulator's screen, 320x640 at 160 dpi, set by `ScreenOverrideRule` (`wm size` and `wm density` through UiAutomation, restored afterwards; nothing changes when the screen already has that size, as on CI). With a poll open and with its results showing it checks that the feed keeps at least one full row with the newest row fully visible, that every poll control can be brought into view, and that the Accessibility Test Framework reports nothing. Try another screen or font scale without code changes:

```powershell
npm run android:test:instrumented -- "-Pandroid.testInstrumentationRunnerArguments.class=org.matchday.live.e2e.R11SmallScreenLayoutTest" "-Pandroid.testInstrumentationRunnerArguments.screen=240x400@120" "-Pandroid.testInstrumentationRunnerArguments.fontScale=1.3"
```

The layout rule (the feed keeps 96 dp, the poll scrolls inside itself when short) is in [ADR 0007](../docs/adr/0007-android-client.md). On the Pixel_10_Pro image the system launcher crashes when the display size changes; the session closes a system "keeps stopping" dialog that holds focus before it starts the app, and logs it (`MatchdayE2E`).

![320x640 with a poll open: before](../docs/img/android-small-before.png) ![after](../docs/img/android-small-after.png)

## CI (phase 3C)

Two jobs in `.github/workflows/ci.yml` ([ADR 0009](../docs/adr/0009-android-ci-and-combined-plan-check.md)):

- **`android-unit`** (no emulator): `gradlew spotlessCheck lint test jacocoTestCoverageVerification verifyScenarioNames verifyNoFixedSleeps assembleDebug assembleDebugAndroidTest`; uploads the unit JUnit and the lint and JaCoCo reports.
- **`android-e2e`** (every pull request, 45 min at most; median 6 min over the runs up to 2026-12-24): enables KVM, starts the Compose stack, starts `npm run net-switch` in the background (log: `reports/android/net-switch.log`) and waits until `GET http://127.0.0.1:5900/state` answers, then boots an API 37.2 `google_apis_ps16k` x86_64 emulator with `reactivecircus/android-emulator-runner@v2` and runs `node android/run-instrumented.mjs`, the same command as locally. No retries, no AVD cache yet. Artifacts: `junit-android` (`reports/junit/android`, read by the `plan-check` job) and `android-failures` (`reports/android/failures/<method>/`, `app/build/reports`, the net-switch log). On failure the job also prints the stack logs.

To debug a failed run: open `android-failures` (`error.txt`, `screenshot.png`, `hierarchy.xml`, `frames.txt`, `control-calls.txt`, `logcat.txt`); in `logcat.txt`, `MatchdayE2E` lines are the harness step log (each clock advance, network switch, wait and how long it took, each WebSocket handshake and its outcome).

## Consumer pacts (phase 5B)

`:core` is a Pact consumer of live-sim and vote-service ([ADR 0013](../docs/adr/0013-contracts.md), [contracts/README.md](../contracts/README.md)). `core/src/test/kotlin/org/matchday/live/core/pact` holds one test class per provider, written with Pact JVM 4.7.7 (`au.com.dius.pact:consumer`, the official JVM implementation; test scope only). Each test feeds one message or answer through the real decoders, `LiveClient`, `VoteClient`, `VoteFlow` and `MatchStore` (HTTP calls go through `MatchApi` and the JDK's HttpClient to Pact's mock server) and asserts what the client does; the interaction is recorded only when the test passes. The class writes `contracts/pacts/android-live-sim.json` and `android-vote-service.json` from scratch, sorted, with one line ending, so two runs give the same bytes. `npm run android:test:pacts` runs only them; `android-unit` fails when the committed files differ from what the tests wrote.

## Configuration

| setting | default | intent extra |
| ------- | ------- | ------------ |
| live-sim base URL | `http://10.0.2.2:4000` | `live_url` |
| vote-service base URL | `http://10.0.2.2:4100` | `vote_url` |
| member | `member-a` | `member` (1–64 letters, digits or `. _ : -`) |

An invalid value falls back to its default. Example: `adb shell am start -n org.matchday.live/.MainActivity --es member member-b`. `10.0.2.2` is the emulator's address for the host. Cleartext http is allowed **only in the debug build** and only to `10.0.2.2`, `localhost` and `127.0.0.1`; the release build allows none. The debug build also requests `ACCESS_LOCAL_NETWORK`: Android 17 (API 37) blocks private addresses such as 10.0.2.2 without it. It is a runtime permission, so grant it with `adb shell pm grant` (3B tests use a grant rule). In the debug build an instrumented test can replace the `AppGraph` (OkHttp client builder, base URLs, scheduler) through `AppGraphs.override` before the activity starts.

## Element ids

Every id in [test-plan/element-ids.md](../test-plan/element-ids.md) is a `Modifier.testTag` with the same text, and the root sets `testTagsAsResourceId`, so UI Automator sees them as resource ids. `ElementIdsTest` parses the table and fails if `ElementIds` and the table drift. Poll options are buttons (tap to vote); after close they are result rows. Back closes the results if they show and otherwise does nothing: it never leaves the match screen (FOCUS-001).

## Versions

AGP 9.5.3 (built-in Kotlin), Gradle 9.9.4, Kotlin 2.5.0 with the Compose compiler plugin, Compose BOM 2026.12.00 (Material 3), activity-compose 1.13.0, lifecycle 2.11.1, core-ktx 1.20.0, kotlinx-coroutines 1.11.0, kotlinx-serialization-json 1.13.0, OkHttp 5.5.1, JUnit 4.13.2 + kotlin.test, Spotless 8.12.0 with ktlint 1.8.0, JaCoCo 0.8.16. compileSdk 37.2, targetSdk 37, minSdk 26. All pinned in [gradle/libs.versions.toml](gradle/libs.versions.toml).

## Tests

JVM only in 3A. Test names carry risk ids (`R-04 duplicates at or below the applied seq are dropped…`), not scenario ids. Tests never sleep: they run on `runTest` virtual time and paint frames by hand.

| suite | covers |
| ----- | ------ |
| `:core` | Messages (R-08), LiveClient (resume, reset, 4001, duplicates, out of order, gap timeout, burst batching, connected with the snapshot), VoteClient, GameState (every event type), ServerClock (and a scan proving no main source reads the wall clock, R-05), VoteFlow (same-key retries, 409 cases, no second option, kill switch), UiState visibility, FocusPlan, MatchApi, MatchStore (both arrival orders, focus, Back, kill switch, announcer, countdown), ElementIds against the shared table. |
| `:app` | `AppConfig` (defaults, extras, invalid values), `ScreenModel` (texts, ids, label-in-name), `CleartextConfigTest` (debug-only cleartext), `OverlayV2ModelTest` (v1 and v2 give the same screen model for 1,248 screens; v2's copy table). |
| `:core` overlay v2 (phase 7B) | `OverlayFlagTest` (2 only for exactly true, malformed values, read from the snapshot and every flag_change), `OverlayParityTest` (the same UiState for 3,600 states, never both layers, percentages, the layer decision), `MatchStoreTest` (flips mid ad break and mid poll keep the ad, the poll behind it, focus, the announcer and a vote in flight). |
| `:testkit` | Also `ParityTraceTest` (the trace model: request and WebSocket normalisation, `<key-N>`, `<run>`, invariant counts, file names) and `StackClient` load with flags, `setFlag`'s seq, `tallyVersion`. |

Counts (2026-12-24): `:core` 194, `:app` 18, `:testkit` 40 JVM tests; 26 instrumented tests (19 scenario tests, the frame recorder self-test and the R-11 checks).

## Overlay v2 and migration parity (phase 7B)

The player overlay has two implementations behind the live-sim flag `overlay.v2` ([ADR 0015](../docs/adr/0015-overlay-migration-parity.md)): v1 (the classic one, the default and the kill switch) and v2 (`:core` `OverlayV2.kt`, `:app` `ui/overlay/v2`). The flag is read from the game state on every state; `app-root` carries the version in a custom semantics property (`OverlayVersionKey`, tests only). The instrumented subset VOTE-003 `__a`/`__b`, VOTE-005, FOCUS-001, FLAG-001 and PARITY-001 runs twice (`<name>__overlay_v2` sets the flag at load) and writes a parity trace per run to TestStorage `parity/`; `npm run android:test:instrumented` copies them to `reports/parity/android`, and `npm run parity -- --platform android` compares them. `node android/mutations/overlay-v2.mjs` (with the emulator, the stack and net-switch up) plants six regressions in v2 one at a time and runs the JVM tests, the subset and the comparer (`baseline` for the control run).
