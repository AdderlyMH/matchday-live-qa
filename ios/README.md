# ios

**Phase 4A: done** (the logic). The iOS client of Matchday Live, in Swift. It will follow [live-sim](../live-sim/README.md)'s match feed and [vote-service](../vote-service/README.md)'s live tallies like [tv-web](../tv-web/README.md) and [android](../android/README.md), with the same rules and the same test cases. Design decisions: [ADR 0010](../docs/adr/0010-ios-core-package.md). Owned by the iOS team.

There is no Mac in this project: the app is built and tested **only** on GitHub's macOS runners ([ADR 0001](../docs/adr/0001-monorepo-and-native-clients.md)). So the logic lives in a package that also builds and tests on Linux, and is proven there first.

## What is here

| path | what it is |
| ---- | ---------- |
| `Core/` | The Swift package **MatchdayCore** (`Sources/MatchdayCore`, `Tests/MatchdayCoreTests`): a port of `android/core`. `Messages` and `JSONValue` (loose parsing, R-08), `LiveClient` (resume with `since`/`run`, 4001, dedupe, ordering by seq, 2000 ms gap timeout, one batch per frame), `VoteClient`, `GameState` (pure reducer), `ServerClock` (server time, never the device clock, R-05), `VoteFlow` (one Idempotency-Key per poll reused across retries, 409 cases), `UiState` (what is visible: never the ad overlay and the poll panel together, R-01), `FocusPlan` (focus target after each change, R-11), `ElementIds` (the shared `accessibilityIdentifier` ids), `MatchApi`, `MatchStore` (wires it all). Foundation only. I/O and time behind `LiveTransport`, `HttpTransport`, `Scheduler` and a monotonic clock. |
| `Core/.swift-format` | The formatter and linter config (swift-format defaults, line length 120). |
| `scripts/coverage-check.sh` | Fails when MatchdayCore's line coverage is under 90 %. |
| `run-swift.mjs` | Runs the package's checks in Docker, for the npm scripts below. |

Why Linux-compatible: Foundation without URLSession, Combine or Dispatch is the same on Linux and Apple platforms, so the whole rule set (ordering, reconnects, voting, focus, visibility) is tested on Windows through Docker and on a cheap Linux CI runner, in the same `swift:6.3.3` image. Only what needs Apple frameworks waits for the macOS runner.

## Run it on Windows (PowerShell, Docker Desktop running)

```powershell
npm run ios:test     # swift test (Swift 6 mode, warnings are errors) with coverage, JUnit, then the 90 % gate
npm run ios:lint     # swift format lint --strict
npm run ios:format   # swift format --in-place
```

Each runs `docker run --rm swift:6.3.3` with the repo mounted at `/repo` and the build in a named volume, `matchday-ios-core-build` (fast rebuilds; builds on a Windows bind mount are slow). Remove it with `docker volume rm matchday-ios-core-build`. The first run pulls the image (about 1 GB).

Outputs: `reports/junit/ios-core/MatchdayCore.xml` (JUnit; **not** `reports/junit/ios/`, which plan-check reads for the 4C simulator tests) and the llvm-cov table on the console. On a Mac: `cd ios/Core; swift test`.

## Tests

168 XCTest cases: the 159 of `android/core`, ported one by one with their risk ids (`test_R04_duplicatesAtOrBelowTheAppliedSeqAreDroppedAndDoNotOpenAGap`), plus eight for what the port added, and VOTE-003 split into its two arrival orders. A test whose subject is the core rule of a shared scenario carries the scenario id with the iOS naming of [test-plan/FORMAT.md](../test-plan/FORMAT.md): `test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a` / `__b`, `test_SYNC_002_…`, `test_FLAG_001_…`, eleven in all. They test the core against fakes, so their JUnit stays out of plan-check (above).

Tests never sleep: `VirtualTime` is the scheduler (timers move only when the test advances time, frames come only when it paints one), and fake sockets and fake HTTP are answered by hand. `NoFixedSleepsTests` fails if any source or test file sleeps or starts a real timer; `ServerClockTests` fails if any source reads the wall clock; `ElementIdsTests` reads [test-plan/element-ids.md](../test-plan/element-ids.md) and fails if `ElementIds` and the ids it lists for ios drift.

| suite | covers |
| ----- | ------ |
| `MessagesTests` | Parsing, unknown fields and types, garbage (R-08), JSON escaping. |
| `LiveClientTests` | First connection, resume with `since`/`run` (SYNC-002), reset, 4001, duplicates, out-of-order arrival, gap timeout, one batch per frame, backoff, stop. |
| `VoteClientTests` | Tally reducer (versions, poll state moves forward only), reconnects. |
| `GameStateTests` | Every event type, snapshots, runs, the feed, clock formatting. |
| `ServerClockTests` | Manual and realtime modes, countdown, no wall clock (R-05). |
| `VoteFlowTests` | Same key across retries, backoff, 409 already_voted / poll_closed / poll_not_open, 422 and others, kill switch, dispose. |
| `UiStateTests` | Poll panel visibility (R-01, R-06), the screen, percentages. |
| `FocusPlanTests` | Focus after each layout change, never lost (R-11). |
| `MatchApiTests` | GET /polls, GET /time, the vote request, Idempotency-Key format, URLs, backoff constants. |
| `MatchStoreTests` | The whole client over fakes: VOTE-001 to VOTE-005, SYNC-001, SYNC-003, FLAG-001, FOCUS-001, Back, announcer, countdown, banner, new run, stop. |
| `ElementIdsTests`, `NoFixedSleepsTests` | The shared ids table; CLAUDE.md rule 4. |

Coverage (phase 4A run): **99.31 % of lines** (1589 of 1600), 96.41 % of regions, 96.38 % of functions. Gate: 90 % of lines.

### Mutation proof

Each fault was put into the core alone, the suite run, and the file restored byte for byte.

| mutation | caught by |
| -------- | --------- |
| (a) a retry makes a new Idempotency-Key (`VoteFlow.settle`) | `VoteFlowTests.test_R03_aNetworkErrorRetriesWithTheSameKey…`, `VoteFlowTests.test_R01_409PollNotOpenIsRetriedWithTheSameKey`, `MatchStoreTests.test_VOTE_002_aLostAnswerIsRetriedWithTheSameIdempotencyKey` |
| (b) reconnect without `since` (`LiveClient.connect`) | `LiveClientTests.test_SYNC_002_…`, `test_R03_eventsAcceptedButNotPaintedWhenTheSocketDrops…`, `test_R04_aGapOpenFor2000msForcesAReconnectWithSince…` |
| (c) poll panel shown while the ad overlay is on (`isPollPanelVisible`) | `UiStateTests.test_R01_neverVisibleDuringAnAdBreak…`, `UiStateTests.test_R01_duringAnAdBreakPlayerAdAdOverlayOnNoPoll`, `MatchStoreTests.test_VOTE_005_…` |
| (d) backoff cap 5 s raised to 50 s (`backoffMaxMs`) | `LiveClientTests.test_backoffIs250msDoublingUpTo5s…`, `MatchApiTests.test_backoffIs250msDoublingCappedAt5s` |
| (e) focus not moved to the first option when a poll opens (`FocusPlan.next`) | 9 tests, among them `FocusPlanTests.test_R01_R11_whenThePollPanelAppears…`, `MatchStoreTests.test_VOTE_003_…__a` and `__b`, `MatchStoreTests.test_FOCUS_001_…`, `MatchStoreTests.test_VOTE_005_…` |

As in tv-web's phase 2C finding, (c) is not caught by VOTE-003 (the ad ends in the same batch the poll opens) but by VOTE-005 and the reducer-level tests.

## CI

Job **`ios-core`** in `.github/workflows/ci.yml`, on `ubuntu-latest` with the `swift:6.3.3` image as the job container: `swift build --build-tests` (warnings are errors), `swift format lint --strict`, `swift test` with coverage and JUnit, the coverage gate; artifact `ios-core-reports` (JUnit and the coverage table). No macOS runner in 4A.

## Next

- **4B:** the SwiftUI app on top of MatchdayCore (`accessibilityIdentifier` from `ElementIds`), the URLSession/WebSocket, main-queue scheduler, display-link frame and monotonic clock adapters, built and unit-tested on the macOS runner.
- **4C:** XCUITest scenario tests on the simulator against the real stack, JUnit from the `.xcresult` in `reports/junit/ios/`, and ios turned on in plan-check.
