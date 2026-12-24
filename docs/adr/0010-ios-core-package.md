# ADR 0010: iOS core as a pure Swift package, tested on Linux

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

Phase 4 builds the iOS client of Matchday Live. It must behave exactly like tv-web (ADR 0004) and Android (ADR 0007) on the live moments in the risk register (R-01 to R-06, R-08, R-11, R-13), so the shared scenarios hold on all three platforms. The project has **no Mac and no Xcode**: the dev machine is Windows 11, and iOS can be built and run only on GitHub's macOS runners (ADR 0001), whose minutes cost more and which cannot be used to iterate on logic. Phase 4A therefore ports the logic only, and proves it where it can be proven without a Mac.

## Decision

1. **A pure Swift package, `ios/Core` (package and library `MatchdayCore`),** a faithful port of `android/core`: `JSONValue` and `Messages` (loose parsing, R-08), `LiveClient`, `VoteClient`, `GameState`, `ServerClock`, `VoteFlow`, `UiState`, `FocusPlan`, `ElementIds`, `MatchApi`, `MatchStore`. Same names where they fit, same constants (backoff 250 ms doubling to 5 s, gap timeout 2000 ms, close code 4001, five vote attempts, time sync 1000 ms, countdown tick 250 ms, feed limit 50). No SwiftUI, no UIKit, no Xcode project.

2. **Foundation only, so it runs on Linux.** No URLSession, no Combine, no Observation, no Dispatch in the package. Its unit tests run in the official `swift:6.3.3` Docker image: locally through `npm run ios:test` (Docker Desktop on Windows) and in CI in the same image as the job container. A green local run and a green CI run are the same toolchain on the same OS.

3. **Swift 6.3.3, Swift 6 language mode, tools version 6.0.** Xcode 26.6, the default Xcode on GitHub's macos-26 image since 2026-07-21, ships Swift 6.3.3 (the Swift.org 6.3.3 announcement and Xcode 26.6 notes); `swift:6.3.3` is the matching official image (Ubuntu 24.04, x86_64; `swift --version` prints `Swift version 6.3.3 (swift-6.3.3-RELEASE)`). `swift-tools-version:6.0` is the lowest that has `swiftLanguageModes: [.v6]`, and both toolchains read it. Swift 6 mode means complete strict-concurrency checking; every build passes `-Xswiftc -warnings-as-errors` (on the command line, not as `unsafeFlags`, so the package stays usable as a dependency).

4. **Deployment target iOS 17 (and macOS 14 for running the package's tests on the macOS runner).** The runner's simulators (iOS 26.2, 26.4, 26.5) run any app built for iOS 17 or later; iOS 17 is the first with Observation's `@Observable`, which the 4B SwiftUI app will use to observe the store, and it keeps the app installable on devices two major versions back. The package itself needs nothing newer than Foundation.

5. **One thread, callbacks, no Swift concurrency in the core.** As ADR 0007 point 3: nothing in the package is thread-safe or starts a thread, a `Task` or a timer; every call and callback runs on the scheduler's thread. Kotlin's suspending HTTP calls and `Scheduler.launch` become completion handlers (`Result<…, any Error>`) that the transport delivers on that thread. All I/O and time go through protocols: `LiveTransport`/`ClientSocket` (WebSockets), `HttpTransport` (HTTP), `Scheduler` (`schedule(afterMs:)` and `frame`), `MonotonicClock` (a closure). The types are plain non-`Sendable` classes and value types, so Swift 6 strict concurrency has nothing to object to, and tests stay fully deterministic: a `VirtualTime` fake scheduler, fake sockets, a fake HTTP that the test answers by hand. No real sleep or timer anywhere (a test scans every source and test file for them, the Swift side of Android's `verifyNoFixedSleeps`).

6. **The 4B adapters** live in the app target, not here: a main-queue `Scheduler`, a `CADisplayLink` frame, a monotonic clock (`ProcessInfo.systemUptime`), URLSession HTTP and `URLSessionWebSocketTask`. They hop every callback to the main thread in arrival order before calling the core, like Android's OkHttp listener re-posts to its dispatcher. The view model owns the store on the main actor.

7. **Tests are ported first, case by case,** from `android/core` (159 cases), keeping their intent and risk ids: `test_R04_duplicatesAtOrBelowTheAppliedSeqAreDropped…` (an underscore stands for the hyphen). A unit test whose subject is the core rule of a shared scenario also carries the scenario id with the iOS naming of test-plan/FORMAT.md, and VOTE-003 runs both arrival orders as `__a` / `__b`: eleven tests (VOTE-001 to VOTE-005, SYNC-001 to SYNC-003, FLAG-001, FOCUS-001). Eight Swift-only tests cover what the port added (store-level VOTE-004, percent rounding, JSON escaping, path encoding, a GET with no answer, stale answers after a stop or restart, the sleep scan), and VOTE-003 is split in two: 168 tests in all.

8. **JUnit goes to `reports/junit/ios-core/`, never `reports/junit/ios/`.** plan-check reads `reports/junit/ios/` (the simulator tests of phase 4C, once ios is an active platform). Unit tests against fakes must never count as scenario coverage, even though some carry scenario ids; a separate folder makes that structural, as `android-unit` does for Android. On Linux SwiftPM writes the XCTest xUnit file only with `--parallel`, so the test run uses `--parallel --disable-swift-testing` (no swift-testing tests exist; the flag stops an empty second file).

9. **Gates:** line coverage of `Sources/MatchdayCore` at least **90 %** (`ios/scripts/coverage-check.sh` reads SwiftPM's profile with the toolchain's `llvm-cov`, no other dependency; tests and fakes do not count); `swift format lint --strict` with the toolchain's swift-format and a committed `ios/Core/.swift-format` (defaults, line length 120); `ElementIdsTests` reads `test-plan/element-ids.md` from the checkout (no network) and fails if `ElementIds` and the ids the table lists for ios drift.

10. **Mutation proof (phase 4A).** Five faults put into the core one at a time were each caught: a retry with a new Idempotency-Key, a reconnect without `since`, the poll panel shown during an ad break, the backoff cap at 50 s, and focus not moving to the first option when a poll opens (listed in [ios/README.md](../../ios/README.md#matchdaycore-phase-4a)).

## What is not a literal port

- Coroutines become completions; Kotlin's cancellation of an in-flight `prepare` or `GET /time` becomes a token that makes a late answer a no-op (two Swift-only tests). `CoroutineScheduler` and `FrameClock` are not in the core (4B adapters).
- `StateFlow<UiState>` becomes a `state` property plus `observe(_:)`; as with StateFlow, an equal state is not published again.
- `reduceTallies` returned the same instance for a dropped message, and callers compared identity; value types have no identity, so an internal `reduceTalliesIfChanged` returns nil instead. `assertSame` becomes `XCTAssertEqual`.
- kotlinx.serialization becomes `JSONValue` (decoded with Foundation's `JSONDecoder`) and strict field readers. Every case in the Kotlin tests behaves the same. Untested edges may differ: a JSON `null` for a field that has a default (`"reset": null`, `"flags": null`) makes the message unreadable here.
- `IOException` becomes `TransportError`; `Long` becomes `Int` (64-bit on every target); `SocketListener` is a struct of two closures; `MonotonicClock` is a closure type.

## Consequences

- The logic is proven on every pull request without a Mac, on a cheap Linux runner; nothing here proves SwiftUI rendering, accessibility focus, URLSession behaviour or the package on Apple's Foundation. The `JSONDecoder` rule the parsers rely on (a number never decodes as `Bool`) has a test that will run on macOS in 4B.
- **4B** adds the SwiftUI app (Xcode project generated or committed, `accessibilityIdentifier` from `ElementIds`) and the adapters, built on the macOS runner; the package's tests also run there (`swift test` on macOS).
- **4C** adds XCUITest scenario tests on the simulator against the real stack, JUnit from the `.xcresult` in `reports/junit/ios/`, and turns ios on in plan-check.
