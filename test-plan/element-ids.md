# Shared element ids

One id per element, the same on every platform (rule in [FORMAT.md](FORMAT.md#element-id-naming-rule)): `data-testid` on tv-web, `Modifier.testTag` on Android, `.accessibilityIdentifier` on iOS. A new id is added here in the same PR that first uses it.

Platforms: **web** = tv-web (phase 2A, implemented), **and** = android (phase 3), **ios** = ios (phase 4). "All" means all three.

| id | what it is | platforms |
| --- | --- | --- |
| `app-root` | The root of the match screen. | all |
| `connection-banner` | Present, reading `Reconnecting...`, while the live-sim or vote-service connection is down (including before the first connection). Absent otherwise. | all |
| `score-bar` | The score bar: team names, score, clock, period. | all |
| `score-home` | Home score, digits only. | all |
| `score-away` | Away score, digits only. | all |
| `match-clock` | Match clock, `MM:SS`. | all |
| `match-period` | Period: `Pre-match`, `First half`, `Half time`, `Second half`, `Full time` (an unknown value is shown as sent). | all |
| `player-surface` | The video area. | all |
| `player-state` | Text `playing`, or `ad` while an ad break is active. | all |
| `ad-overlay` | The ad break cover. Present only while an ad break is active. | all |
| `feed-list` | The match feed container, newest first. Focusable; where focus falls back to. | all |
| `feed-item--<event id>` | One feed item, keyed by the live-sim event id (for example `feed-item--evt-0002`): kick-off, goal, half time, full time, ad break start and end, poll open and close. | all |
| `poll-panel` | The poll. Present only when the poll is open (or closed with results not dismissed), no ad break is active, `polls.enabled` is not off and the poll configuration is known. Never present with `ad-overlay`. | all |
| `poll-question` | The poll question; labels the poll group. | all |
| `poll-option--<option id>` | One option. While open: a focusable button that votes. After close: a non-selectable result row. | all |
| `poll-count--<option id>` | Live vote count for that option, digits only. | all |
| `poll-countdown` | Time left while open, `M:SS`, by the server clock. Absent once closed. | all |
| `poll-vote-status` | Empty, `Vote sent`, `Voted`, `Already voted: <option label>`, `Poll closed: vote not counted` or `Could not send vote`. | all |
| `poll-results-label` | Text `Results`; present after the poll closes. | all |
| `poll-dismiss` | Closes the results; focused when the poll closes. | all |
| `announcer` | Screen-reader live region (polite): goals and a poll opening. On mobile the platform announcement API may stand in; the id marks where the text is exposed. | web (and, ios: see note) |

Focus ids on tv-web are the same strings: the D-pad focus model and the end-to-end tests name the focused element by its shared id.

**Overlay versions (phase 7A, tv-web).** The player overlay (`ad-overlay`, `poll-panel` and its children, `connection-banner`, and the `player-state` text) has two implementations, selected by the flag `overlay.v2`; both use exactly the ids above, with the same texts and accessibility attributes. `app-root` carries `data-overlay-version="1"` or `"2"`: a debugging and trace attribute, **not** a shared id (it is the allowed difference AD-001 in [parity/allowed-differences.yaml](parity/allowed-differences.yaml)). Tests must not depend on the overlay version except migration parity tests ([parity/README.md](parity/README.md), PARITY-001).

**Android notes (phase 3A).** Every id above is a `Modifier.testTag` with the same text, and the root sets `testTagsAsResourceId`, so UI Automator sees the ids as resource ids; `android/core` has a test that fails if the app's `ElementIds` and this table drift. `announcer` is a visually hidden (1 dp) polite live region with the `announcer` tag, so tests read the announced text by id. `poll-count--<option id>` sits next to its option button, not inside it, so the count is its own node. Back on the match screen closes the results if they show and otherwise does nothing (it never leaves the screen); the focused element is the Compose input focus (D-pad or keyboard focus). The phase 3B instrumented tests check a scenario's "accessibility focus" as that input focus, plus the element being the first control in the semantics traversal order (the first a screen reader reaches), plus the announcer's text; TalkBack itself is not driven. While it has nothing to announce, `announcer` is hidden from accessibility services (it still exists with its id).

**iOS notes (phase 4A).** `ElementIds` in the MatchdayCore package (`ios/Core`) holds every id above with the same text, for `.accessibilityIdentifier` in the phase 4B SwiftUI app; `ElementIdsTests` reads this table and fails if the two drift (the ids it lists for ios: `all`, or a platforms cell that names `ios`, so `announcer` is included).

**iOS notes (phase 4B).** The SwiftUI app sets each id with `.accessibilityIdentifier`. Containers (`app-root`, `score-bar`, `player-surface`, `poll-panel`, `feed-list`) are `.accessibilityElement(children: .contain)`, so they are found by id and their children keep their own ids; `ad-overlay` is `.combine` (one element whose label is its text). The focused element is VoiceOver focus (`@AccessibilityFocusState`, bound by shared id). `announcer` is a 1 pt, visually hidden text carrying the announced text, hidden from VoiceOver while empty; VoiceOver hears the same text as a queued (polite) announcement. Back (FOCUS-001) is VoiceOver's escape gesture. Feed items are not lazy, so every `feed-item--<event id>` exists without scrolling.

**iOS notes (phase 4C).** The UI tests check "has focus" on the id the app bound VoiceOver focus to (FocusPlan's target, or where VoiceOver moved it), read from the debug-only hook element `testhook-focus`, plus the first control in accessibility order and the `announcer` text: the simulator has no VoiceOver. The `testhook-*` elements (`testhook-violations`, `testhook-focus`, `testhook-votes`, `testhook-frames`) are not shared ids: they exist only in a Debug build launched with `-MATCHDAY_TEST_HOOKS`, never in a release build, and only on iOS ([ADR 0012](../docs/adr/0012-ios-ui-tests.md)).
