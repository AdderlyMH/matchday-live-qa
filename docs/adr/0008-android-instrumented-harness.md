# ADR 0008: Android instrumented test harness

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

Phase 3B implements the shared scenarios that list android as instrumented tests: the real app on the Pixel_10_Pro emulator against the real Docker Compose stack, so plan-check can count Android. The tests must follow each scenario's steps, recreate the same live moments as tv-web's end-to-end suite (ADR 0006), never sleep, never retry, and leave evidence on failure.

## Decision

1. **The emulator reaches the host at 10.0.2.2.** live-sim (:4000), vote-service (:4100) and the network switch (:5000, :5100, :5900) all bind to the host's 127.0.0.1; the emulator's 10.0.2.2 is that address. Nothing on the host listens on other interfaces. The app gets `live_url=http://10.0.2.2:5000` and `vote_url=http://10.0.2.2:5100` (the proxies) as intent extras; the test's own control calls go to :4000 and :4100 directly, so cutting the member's network never cuts the test's control.

2. **ACCESS_LOCAL_NETWORK.** Android 17 (API 37) silently drops connections from apps to private addresses such as 10.0.2.2 unless the app holds `android.permission.ACCESS_LOCAL_NETWORK` (found in phase 3A: sockets stuck in SYN_SENT). The debug manifest requests it; it is a runtime permission, so every test gets it from `GrantPermissionRule` (which grants through the instrumentation's shell identity; it works on API 37). The instrumentation runs in the app's process, so the grant also covers the test's own HTTP calls. The release build neither requests nor needs it.

3. **A separate net-switch tool.** The switchable proxies and their HTTP control moved from tv-web's harness to `tools/net-switch` (an npm workspace with a CLI). tv-web starts them inside Jest on free ports as before; the Android tests cannot start host processes, so the CLI runs next to the stack on fixed ports and the tests call its control API. One implementation cuts the network the same way for both clients, which is what ADR 0006 wanted the proxy for.

4. **Manual-DI hooks (debug only).** `AppGraphs.override` installs, before the activity starts:
   - an OkHttp **application interceptor** that can hold vote requests until the test releases them (the Android form of `hold_vote_requests`, VOTE-004; also used to make "Vote sent" observable as a condition before "Voted");
   - an OkHttp **network interceptor** that records every vote attempt on the wire, with its Idempotency-Key, status and `Idempotent-Replay` header (VOTE-002 asserts one key across attempts);
   - `liveMessageTap`, a new AppGraph field: every WebSocket text frame on OkHttp's thread before the app handles it. Tests wait until a message (an injected duplicate, a flag change) has arrived, then until the main thread is idle, before checking that the screen did or did not change: tv-web watches frames through CDP for the same reason.

5. **Frame recorder.** A Choreographer frame callback on the main thread reads the Compose semantics tree of the resumed activity on every frame and checks the invariants of `FrameInvariants` (`:testkit`): I1 `ad-overlay` and `poll-panel` together (R-01), I2 no focused element while focusable ones exist after ready (R-11), I3 a duplicate `feed-item` tag (R-04), plus I4 an uncaught exception on the main thread. Every test ends with the recorder asserted clean and with at least one frame sampled; a self-test (`FrameRecorderSelfTest`) proves it reports all three on a broken screen. The state log (tags, focused id, announcer and vote status per changed frame) answers "the first frame without the ad overlay already has the poll".

6. **Names and the two verify tasks.** Test methods follow FORMAT.md (`VOTE_003_pollOpensExactlyAsAdBreakEnds__a`) and carry `@Scenario("VOTE-003")`. `verifyScenarioNames` fails when a name and its annotation disagree, a scenario test has no annotation, or the scenario is unknown or does not list android; `verifyNoFixedSleeps` fails on `Thread.sleep`, `SystemClock.sleep` and `delay(` in androidTest sources. Both are JVM code in `:testkit` with unit tests, run as Gradle tasks wired into `check`. AGP writes the bare method name into the JUnit XML (the device is only in the file name and a property), so plan-check's `__a`/`__b` rule needed no change.

7. **Waits.** `composeRule.waitUntil` with a condition (Env.WAIT_MS, 20 s, only bounds a hang), vote-service `wait-for-seq` with `min_run` after every advance, and the wire tap. The Compose rule is the v2 `createEmptyComposeRule` around an `ActivityScenario` the session launches with the extras.

8. **Failure artifacts.** A `TestWatcher` writes `screenshot.png`, `hierarchy.xml` (UI Automator), `logcat.txt`, `error.txt`, `control-calls.txt`, `frames.txt` and `votes.txt` to TestStorage (`useTestStorageService`); AGP pulls them, and `npm run android:test:instrumented` copies them to `reports/android/failures/<method name>/`. Folder names are capped at 60 characters: AGP pulls under a long build path and Windows refuses paths over 260 characters (found here: one test's artifacts were silently lost).

9. **No retries, animations off.** A failure fails the run. The npm script turns the three animation scales off and restores them afterwards, also on failure.

10. **`:testkit`.** The harness logic that needs no device is plain Kotlin on the JVM with unit tests: `StackClient`, `NetSwitchClient`, `VirtualTimeline`, `FrameInvariants` and the source rules. androidTest uses it as a project dependency.
11. **liveMessageTap ships in release builds (accepted, phase 3C review).** The field lives on the production `AppGraph` with a no-op default, because the debug-only part is the hook that replaces the graph (`AppGraphs.override`), not the graph itself. In a release build nothing can set it, so it costs one no-op call per WebSocket message and exposes nothing; moving it to a debug-only subclass would split the graph for no gain. Revisit if the graph grows more test-only fields.

## Consequences

- The suite needs Docker, the net-switch CLI and an emulator: phase 3C adds the CI job and turns android on in plan-check.
- Tests share one stack and run one at a time, like tv-web's.
- "Accessibility focus" in the scenarios is checked as input focus plus traversal order (the first control a screen reader reaches) plus the live-region text; TalkBack itself is not driven.
