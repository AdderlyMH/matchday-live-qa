# ADR 0007: Android client

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

Phase 3A builds the Android client of Matchday Live. It must behave exactly like tv-web (ADR 0004) on the live moments in the risk register (R-01 to R-06, R-08, R-11, R-13), on a phone in portrait, so the shared scenarios in `test-plan/scenarios/` hold on both platforms. Phase 3B adds instrumented tests (Compose, Espresso, UI Automator) and the emulator CI job; 3A must leave the hooks they need.

## Decision

1. **A port, not a redesign.** Every rule in tv-web's `src/logic` and `src/app` (view-model, app-store) is ported to Kotlin with the same names where they fit, and tv-web's unit tests are translated case by case, keeping the risk ids in the test names. Scenario ids stay out of JVM test names: they belong to the 3B instrumented tests that plan-check counts.

2. **Two Gradle modules.**
   - `:core`: plain Kotlin on the JVM, no Android classes. Messages (kotlinx.serialization, `ignoreUnknownKeys`, unknown types are `null`, never a crash: R-08), `LiveClient`, `VoteClient`, the `GameState` reducer, `ServerClock`, `VoteFlow`, the `UiState` rules, `FocusPlan`, `ElementIds`, `MatchApi` and `MatchStore` (the port of tv-web's app-store). All I/O goes through `LiveTransport`, `HttpTransport`, `Scheduler`, `FrameClock` and `MonotonicClock`; tests use fakes and `runTest` virtual time and never sleep. JaCoCo gate: 85 % lines and branches.
   - `:app`: `MainActivity`, `MatchViewModel` (a `StateFlow<UiState>`), OkHttp transports, the Compose screen, and the pure `AppConfig` and `ScreenModel` mappings with JVM tests. No Robolectric.

3. **One thread.** `MatchStore` and everything under it are not thread-safe by design: every call and callback runs on the scheduler's dispatcher (`Dispatchers.Main` in the app, a test dispatcher in tests). The OkHttp WebSocket listener re-posts each message to that dispatcher in arrival order; HTTP runs on `Dispatchers.IO` and resumes there.

4. **Batching (R-01).** As in tv-web, `LiveClient` hands everything accepted before the next frame to the store as one batch. The frame boundary is `Choreographer` (`ChoreographerFrameClock`); one batch is one `StateFlow` value, so `ad_break_end` and `poll_open` of one tick are drawn in one frame in either arrival order.

5. **Manual DI, debug-only hook.** `AppGraph` holds what the view model takes from the platform: the `OkHttpClient.Builder` factory (3B adds an interceptor that holds vote requests for VOTE-004), base URL overrides, the dispatcher, the `Scheduler` factory and the monotonic clock. `AppGraphs.current()` returns it. The debug source set's `AppGraphs` has a `@Volatile var override` an instrumented test sets before launching the activity; the release source set's `AppGraphs` has no override. No Hilt: the graph is six fields.

6. **Configuration.** Base URLs default to `http://10.0.2.2:4000` (live-sim) and `http://10.0.2.2:4100` (vote-service), the emulator's address for the host; the member defaults to `member-a`. Optional intent extras `live_url`, `vote_url`, `member` override them; an invalid value falls back to its default (tv-web's rule). AppGraph overrides win over extras.

7. **Cleartext http only in debug.** The main manifest sets `usesCleartextTraffic="false"`. The debug source set adds a network security config that allows cleartext only to `10.0.2.2`, `localhost` and `127.0.0.1` (no subdomains); the base config forbids it. `CleartextConfigTest` reads the XML files and fails if this changes. The debug manifest also requests `ACCESS_LOCAL_NETWORK`: Android 17 (API 37) silently drops connections from apps to private addresses such as 10.0.2.2 without it (found on the emulator in 3A: the sockets stayed in SYN_SENT). It is a runtime permission; tests grant it.

8. **Back.** A `BackHandler` on the match screen consumes Back: it closes the poll results when they show, and otherwise does nothing, so Back never leaves the screen during a show (FOCUS-001, which is written for a TV remote). **A real consumer phone app would let Back leave the screen** (Android's back navigation expects it, and predictive back shows it); we keep tv-web's rule so one scenario holds on every platform, and would revisit it with product before a real release.

9. **Focus (R-11).** `FocusPlan` is a pure port of tv-web's `reconcileFocus`: the first option when the panel appears, `poll-dismiss` after close, the nearest remaining item or `feed-list` when the focused element disappears, never empty. The screen keeps one `FocusRequester` per shared id and requests `UiState.focus` after each change; `onFocusChanged` reports focus moved by a D-pad or keyboard back to the store. Buttons set `focusProperties { canFocus = true }` so a requested focus also lands in touch mode. Every focusable control draws a 4 dp focus ring.

10. **Accessibility naming rule.** A control's accessible name is its visible text: buttons use Material's merged semantics from their `Text` and never set a different `contentDescription`, so the name always contains the visible text (WCAG 2.5.3 Label in Name, the bug tv-web had). Counts sit outside the option buttons, so `poll-count--<id>` stays its own node for UI Automator. Controls are at least 56 dp tall (48 dp minimum), text sizes are in sp, and every text/background pair meets AA (white on navy 18:1, muted `#C9D3E3` on navy 12:1, near-black on gold 10:1, white on the banner red 9:1, white on the chosen green 5:1). `announcer` is a 1 dp, clipped polite live region, present in the accessibility tree. The root sets `testTagsAsResourceId` so UI Automator sees every shared id.

11. **Toolchain.** Versions are pinned in `android/gradle/libs.versions.toml` (AGP 9.5.3 with built-in Kotlin, Gradle 9.9.4, Kotlin 2.5.0, Compose BOM 2026.12.00). compileSdk is 37.2: AGP 9.5 supports up to API 37, and Compose 1.13 requires at least 37.1. Kotlin warnings are errors; Android Lint runs on both modules (accessibility checks as errors); ktlint runs through Spotless.

12. **Small screens (phase 3D, R-11).** The poll panel and the feed share the height left under the player in one small custom layout (`PollAndFeed`): the feed always keeps at least 96 dp (one full row, even at font scale 1.3), and the poll takes its natural height up to what is left, scrolling inside itself when that is not enough. On a tall screen nothing changes; on the CI emulator's 320x640 screen at 160 dpi the feed used to shrink to a strip a few pixels high with a poll open (unreachable, and ATF flagged the empty focusable feed-list). The poll is composed before the feed, so the shared ids and the D-pad focus order are unchanged, and Compose scrolls a focused option into view. tv-web does not have this problem: its 1920x1080 stage puts the poll over the player and gives the feed its own column. Not solved yet: at font scale 2.0 on 320x640 the wrapped team names in the score bar and the fixed 16:9 player leave no height for the poll at all (`R11SmallScreenLayoutTest` with `-e fontScale 2.0` shows it); 240x400 at 120 dpi and font scale 1.3 pass.

## Consequences

- 3B can drive the real app against the Compose stack, replace the OkHttp client and scheduler before launch, and find every element by its shared id.
- The JVM suites cover the rules; nothing in 3A proves rendering, real focus on a device, or TalkBack behaviour. 3B owns those.
- Back behaves like a TV app, not a phone app (point 8).
