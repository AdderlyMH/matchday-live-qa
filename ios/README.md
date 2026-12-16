# ios

**Phases 4A and 4B: done** (the logic, the network layer and the app). The iOS client of Matchday Live: a SwiftUI iPhone app (portrait) that follows [live-sim](../live-sim/README.md)'s match feed and [vote-service](../vote-service/README.md)'s live tallies like [tv-web](../tv-web/README.md) and [android](../android/README.md), with the same rules and the same test cases. Design decisions: [ADR 0010](../docs/adr/0010-ios-core-package.md) (the core package) and [ADR 0011](../docs/adr/0011-ios-app.md) (the app, the network layer, XcodeGen, test hooks). Owned by the iOS team.

There is no Mac in this project: the app is built and tested only on GitHub's macOS runners ([ADR 0001](../docs/adr/0001-monorepo-and-native-clients.md)). So everything that can live outside Apple's SDKs does, and is proven on Linux (Docker on Windows, and a Linux CI job) first.

## Layout

| path | what it is | built and tested where |
| ---- | ---------- | ---------------------- |
| `Core/` | Swift package **MatchdayCore** (package name), two libraries. **MatchdayCore**: the logic, a port of `android/core` (ADR 0010). **MatchdayNet**: the real adapters for the core's protocols: `URLSessionHttpTransport`, `URLSessionLiveTransport` (URLSessionWebSocketTask), `QueueScheduler`, `QueueThread`, monotonic clock, secure random bytes. Foundation and Dispatch only. | Linux (Docker, CI `ios-core`) and macOS (CI `ios-app`) |
| `Core/Tests/MatchdayNetIntegrationTests` | MatchdayNet against the real Compose stack. | Linux, locally: `npm run ios:test:net` |
| `MatchdayLive/Sources/Model` | The app's platform-neutral code: `AppConfig` (launch configuration), `MatchViewModel` (`@Observable`, the main-actor bridge), `ScreenModel` (UiState to texts and ids), `PollFeedSplit` and `MatchScreenMetrics` (the small-screen rule), `Palette` (Android's colours and the WCAG check), `AppWiring` (the real store), `TestHooks/VoteHook` (debug only). | Linux (through `MatchdayLive/Package.swift`) and the simulator |
| `MatchdayLive/Sources/App` | SwiftUI and Apple-only code: `MatchdayLiveApp`, `MatchScreen`, the score bar, player, poll panel, feed, banner and announcer views, `PollFeedLayout`, `DisplayLinkFrames` (CADisplayLink), `TestHooksControl` (Darwin notifications, debug only). | macOS runner only |
| `MatchdayLive/Tests/MatchdayLiveTests` | The app's unit tests (XCTest). | Linux and the simulator |
| `MatchdayLive/Package.swift` | **Not the app's build.** Compiles `Sources/Model` as the module `MatchdayLive` and runs the app's unit tests on Linux with the same Swift 6.3.3 as Xcode 26.6. | Linux |
| `MatchdayLive/Info.plist`, `Info-Debug.plist` | Release has no ATS exception; Debug allows local networking only (`NSAllowsLocalNetworking`). | checked by tests on both |
| `project.yml` | XcodeGen spec: targets `MatchdayLive` (iOS 17.0, `org.matchday.live`) and `MatchdayLiveTests`; `MatchdayLiveUITests` comes in 4C. The `.xcodeproj` is generated and never committed. | Linux (`npm run ios:project:check`) and CI |
| `.swift-format`, `scripts/coverage-check.sh`, `run-swift.mjs` | Formatter config (defaults, line length 120), the 90 % line gate, the Docker runner for the npm scripts. | |

## Run it on Windows (PowerShell, Docker Desktop running)

```powershell
npm run ios:test            # both packages: Swift 6 mode, warnings are errors, coverage, JUnit, 90 % line gates
npm run ios:lint            # swift format lint --strict, both packages
npm run ios:format          # swift format --in-place
npm run ios:project:check   # XcodeGen 2.49.1 validates ios/project.yml and generates the project in the container
npm run compose:up          # then:
npm run ios:test:net        # MatchdayNet against the stack, through host.docker.internal
npm run compose:down
```

Everything runs in `swift:6.3.3` with the repo mounted at `/repo`. Builds go to the Docker volume `matchday-ios-build`, XcodeGen (built from source on the first `ios:project:check`, about 5 minutes) to `matchday-xcodegen`; `docker volume rm matchday-ios-build matchday-xcodegen` removes them. Reports: `reports/junit/ios-core/` (MatchdayCore and MatchdayNet), `reports/junit/ios-app-linux/` (the app's tests on Linux), `reports/junit/ios-net/` (integration). None is `reports/junit/ios/`, which plan-check reads for the 4C simulator tests.

**What only the macOS runner proves:** that `Sources/App` compiles (SwiftUI, UIKit, QuartzCore); the Xcode project as generated; the unit tests inside the app on the simulator; a connected WebSocket (URLSession WebSockets do not work on Linux: the image's libcurl has none, the task fails with `-1002`, which the adapter reports as 1006); that Apple's URLSession hands the vote hook the body the way the hook reads it (the same tests run on Linux, where corelibs hands it over too; on Apple platforms it usually arrives as an unopened `httpBodyStream`); the Release build without hooks; real VoiceOver focus, announcements, Dynamic Type and layout on a device size.

## The app

One screen, portrait iPhone, the same as Android's: connection banner, score bar, the 16:9 player with the ad overlay, the poll panel (question, countdown, option buttons with live counts, vote status, results and the dismiss button) above the match feed, and a hidden `announcer`.

- **Rules from tv-web and Android:** the core decides everything; the ad overlay and the poll panel are never on screen together (R-01, also enforced in ScreenModel); the feed keeps at least one full row and the poll scrolls inside the rest (android phase 3D).
- **Accessibility:** every shared id is an `accessibilityIdentifier`; containers use `.accessibilityElement(children: .contain)` so children keep their ids (`ad-overlay` alone uses `.combine`). VoiceOver focus follows FocusPlan through `@AccessibilityFocusState` (first option when a poll opens, `poll-dismiss` when it closes, `feed-list` after dismiss); goals, a poll opening and the banner are queued (polite) announcements. Accessible names are the visible text; controls are at least 56 pt; Dynamic Type; colours meet WCAG AA. VoiceOver's escape gesture is FOCUS-001's Back.
- **Launch configuration:** `-LIVE_URL`, `-VOTE_URL`, `-MEMBER` launch arguments or the `LIVE_URL`, `VOTE_URL`, `MEMBER` environment; defaults `http://127.0.0.1:5000`, `http://127.0.0.1:5100` (net-switch; the simulator shares the host's network) and `member-a`. An invalid value shows an error screen instead of starting.
- **Test hooks (debug builds, `-MATCHDAY_TEST_HOOKS`):** a URLProtocol records every vote request with its Idempotency-Key and holds vote requests until released; a UI test switches holding with the Darwin notifications `org.matchday.live.testhooks.hold-votes` and `org.matchday.live.testhooks.release-votes`. Release builds contain none of it (CI checks the binary).

## Tests

| target | tests | covers |
| ------ | ----- | ------ |
| `MatchdayCoreTests` | 168 | The core (phase 4A, below). |
| `MatchdayNetTests` | 20 | Request building (method, body, JSON content type, Idempotency-Key), answer mapping (any status is an answer, no answer is a failure), the HTTP transport through a stub URLProtocol (completions on the core thread, no retries), the WebSocket adapter over a fake connection (arrival order on the core thread, binary ignored, 4001 passed on, 1006 for a drop, nothing after close), the real WebSocket task to a closed port (1006), the queue scheduler (deadline order, cancel wins, frames never synchronous). |
| `MatchdayNetIntegrationTests` | 4 on Linux | GET /polls and /time; a vote replayed with the same key (200, the first body, `Idempotent-Replay: true`, counted once); 409 `already_voted`; on Linux, the live socket reported as 1006. On Apple platforms instead: snapshot and events in seq order, resume with `since` and `run`, 1006 on `inject/disconnect`, 4001 on a new load. |
| `MatchdayLiveTests` | 46 on Linux | AppConfig (defaults, arguments, environment, precedence, every invalid value fails with its name), ScreenModel (port of android's, plus R-01 and id checks), the view model over a real store and fakes (states, voting, focus, Back, start/stop) and through the real adapters with frames from a background queue (the main-actor hop), the launch wiring, the palette's WCAG ratios, the small-screen split (iPhone SE size, twice the text size), the vote hook (records, holds, releases, forwards failures), the Info.plists, no sleeps. |

Coverage (phase 4B run): `Core/Sources` **98.99 % of lines** (1857 of 1876), `MatchdayLive/Sources/Model` **91.98 %** (321 of 349). Gates: 90 % of lines each.

Tests never sleep (CLAUDE.md rule 4): the core runs on `VirtualTime`; the network and app tests wait on XCTest expectations or the stack's own `wait-for-seq`; scans in both packages fail on `sleep`, `asyncAfter`, `Timer.` and similar in any test.

### MatchdayCore (phase 4A)

168 XCTest cases: the 159 of `android/core`, ported one by one with their risk ids, eight for what the port added, and VOTE-003 split into its two arrival orders. Eleven carry a shared scenario id with the iOS naming of [test-plan/FORMAT.md](../test-plan/FORMAT.md) (`test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a` / `__b`, `test_SYNC_002_…`, …); they test the core against fakes, so their JUnit stays out of plan-check. Mutation proof (each fault alone, restored byte for byte): a retry with a new Idempotency-Key, a reconnect without `since`, the poll panel during an ad break, the backoff cap at 50 s, and focus not moving to the first option were all caught (details in [ADR 0010](../docs/adr/0010-ios-core-package.md)).

## CI

- **`ios-core`** (`ubuntu-latest`, `swift:6.3.3` container): builds both packages, `swift format lint --strict`, MatchdayCore and MatchdayNet tests (integration target skipped) and the app model tests, two coverage gates; artifact `ios-core-reports`.
- **`ios-app`** (`macos-latest` = macos-26 arm64, Xcode 26.6 pinned with `DEVELOPER_DIR`, 40 minutes): prints `xcodebuild -version`, `swift --version` and the available simulators; installs XcodeGen 2.49.1 from the GitHub release asset `xcodegen.zip`, checked against the SHA-256 in the workflow and by `xcodegen --version` (`npm run ios:project:check` fails if its own pin and the workflow's differ); runs the package's unit tests on macOS; generates the project; `xcodebuild test` on `iPhone 17, iOS 26.5` with a result bundle and code coverage, through `xcbeautify` (raw log kept); builds Release for the generic simulator and checks it has no test hook and no ATS exception; uploads `ios-app-reports` (the `.xcresult` and the logs) always.

To debug a failed `ios-app` run: open `ios-app-reports`, read `xcodebuild-test.log` (raw compiler and test output) or open `MatchdayLive.xcresult` in Xcode.

## Next

- **4C:** `MatchdayLiveUITests` (XCUITest, one test per shared scenario that lists ios) on the simulator against live-sim, vote-service and net-switch started with Node on the macOS runner (no Docker there), JUnit from the `.xcresult` in `reports/junit/ios/`, ios turned on in plan-check, and `ios:test:net`'s WebSocket tests in CI.
