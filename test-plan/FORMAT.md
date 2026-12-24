# Shared scenario format

Each live behaviour is described once, in a platform-neutral YAML file at `test-plan/scenarios/<ID>.yaml`. Each platform implements it as a test, and **plan-check** ([plan-check/README.md](plan-check/README.md)) validates every file against this page and checks that every P0 scenario is implemented on every active platform it lists.

## Fields

| field               | required | type                               | meaning                                                                                                                                                                                                                                                                |
| ------------------- | -------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                | yes      | string                             | `<FEATURE>-<NNN>`: 2–6 capital letters (no digits: `A11Y` is not allowed, so accessibility scenarios use `AXE`), a hyphen and three digits, for example `VOTE-003`. Never reused, even if the scenario is deleted. Must match the file name.                           |
| `title`             | yes      | string                             | One line, in plain words, saying what happens.                                                                                                                                                                                                                         |
| `feature`           | yes      | string                             | Feature area: `vote`, `feed`, `score`, `overlay`, `flags`, `schedule`, `focus`, …                                                                                                                                                                                      |
| `priority`          | yes      | `P0` \| `P1` \| `P2`               | P0: a show-stopping live behaviour; must be implemented on every listed platform, or CI fails. P1: important; missing implementations are reported but do not fail CI. P2: nice to have; no scenario is P2 yet, and there is no nightly run for them.                                                                 |
| `risks`             | yes      | list of strings                    | Risk ids from [docs/risk-register.md](../docs/risk-register.md), for example `[R-01]`.                                                                                                                                                                                 |
| `platforms`         | yes      | list                               | Any of `tv-web`, `android`, `ios`.                                                                                                                                                                                                                                     |
| `live_sim_scenario` | yes      | string                             | File name of the live-sim timeline that plays this scenario, under `live-sim/scenarios/`.                                                                                                                                                                              |
| `parity_flags`      | no       | list of flag names                 | Migration parity (phase 7): the scenario also runs with each flag on from the start, and the two runs are compared (see [Parity runs](#parity-runs)). Each flag must be declared by the live-sim scenario.                                                             |
| `parity_platforms`  | no       | list of platforms from `platforms` | Phase 7B: the platforms on which the `parity_flags` runs are **required** (see [Parity runs](#parity-runs)). Absent: optional on every platform. Needs `parity_flags`.                                                                                                 |
| `planned`           | no       | map of platform to phase           | Platforms the scenario will target from a later phase, not listed in `platforms` yet, for example `{ android: 7B, ios: 7B }`. plan-check shows them as `planned` (with the phase) and does not require a test; a platform is in `platforms` or in `planned`, not both. |
| `preconditions`     | no       | list of strings                    | State before t+0 (flags, member, poll config).                                                                                                                                                                                                                         |
| `steps`             | yes      | list                               | Ordered steps; see below.                                                                                                                                                                                                                                              |
| `notes`             | no       | string                             | Anything an implementer must know: edge cases, known platform differences, why the scenario exists.                                                                                                                                                                    |

Each **step** has:

| field     | required                  | meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`      | yes                       | Time relative to scenario start on live-sim's **virtual clock**, written `t+<n>ms` (for example `t+0ms`, `t+1500ms`). `t-<n>ms` is allowed only for leading steps that happen before the show starts (for example opening the app on the pre-match state); steps are in time order. In live-sim scenario YAML the same time is a whole number of ms from scenario start: `t+0ms` is `at: 0`, `t+1500ms` is `at: 1500`. Steps with the same `at` happen in the same tick, in the order listed unless `order` says otherwise. |
| `event`   | one of `event` / `action` | A live-sim event emitted at that time (`ad_break_start`, `ad_break_end`, `poll_open`, `poll_close`, `goal`, `flag_change`, …).                                                                                                                                                                                                                                                                                                                                                                                              |
| `action`  | one of `event` / `action` | Something the test does, from the list in [Actions](#actions).                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `payload` | no                        | Data sent with the event, for example `{ poll_id: poll-1 }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `order`   | no                        | For same-tick events: `as_listed` (default) or `both`. `both` means the test runs twice, once in each **arrival** order, and the expected result must hold in both. live-sim changes only the order in which clients receive the events (`POST /control/advance` with `arrival: reversed_within_tick`); seq numbers never change, so clients must apply events in seq order, not arrival order.                                                                                                                             |
| `expect`  | yes                       | List of expected results after this step, written against **shared element ids** (see below). Each item must be checkable on every platform.                                                                                                                                                                                                                                                                                                                                                                                |

### Actions

plan-check accepts only these actions, so a typo is caught:

| action                                                                     | what the test does                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launch`                                                                   | Opens the app on the match screen (for a scenario where the member arrives late).                                                                                                                                                                                            |
| `{ press: <key> }`, key one of `UP`, `DOWN`, `LEFT`, `RIGHT`, `OK`, `BACK` | A remote key on tv-web. On mobile the test does the equivalent: taps the element the step names, or the system Back.                                                                                                                                                         |
| `{ vote: <option id> }`                                                    | The member votes for that option the platform's normal way (tv-web: D-pad to `poll-option--<option id>`, then OK; mobile: tap it).                                                                                                                                           |
| `disconnect` / `reconnect`                                                 | The test's network switch cuts / restores the member's network (tv-web: switchable proxies in front of live-sim and vote-service, see [tv-web/e2e/README.md](../tv-web/e2e/README.md#the-network-switch); mobile: the platform's test network hook).                         |
| `background` / `foreground`                                                | Mobile only: the app is sent to the background / brought back. **No scenario uses these yet** (R-14 is not tested).                                                                                                                                                                                                               |
| `hold_vote_requests` / `release_vote_requests`                             | The test holds the member's next vote requests on the client side before they reach vote-service, then lets them go (tv-web: Puppeteer request interception; Android: an OkHttp test interceptor; iOS: a URLProtocol stub). Used to order "close, then vote" exactly (R-13). |
| `{ control: fail_next }`                                                   | vote-service `POST /control/fail-next`; `payload` is its body, for example `{ count: 1, mode: drop_response_after_commit }`.                                                                                                                                                 |
| `{ control: inject_disconnect }`                                           | live-sim `POST /control/inject/disconnect`: every `/live` socket drops at once.                                                                                                                                                                                              |
| `{ control: inject_duplicate }`                                            | live-sim `POST /control/inject/duplicate`; `payload` is `{ event_id }`.                                                                                                                                                                                                      |

A new action is added here and to plan-check (`src/validate.ts`) in the same PR.

Tests advance the virtual clock to each step's `at`. They never sleep in real time and never wait on time: end-to-end steps wait with vote-service `POST /control/wait-for-seq { seq }` until vote-service has applied the step's live-sim events, and after a scenario load or reset they also pass `min_run` (the run id from live-sim's load or reset response), so a wait cannot be satisfied by the previous run's seq numbers.

## Worked example: VOTE-003

`test-plan/scenarios/VOTE-003.yaml`

```yaml
id: VOTE-003
title: Poll opens exactly as the ad break ends
feature: vote
priority: P0
risks: [R-01, R-04]
platforms: [tv-web, android, ios]
live_sim_scenario: vote-003-poll-on-ad-break-end.yaml

preconditions:
  - Flag polls.enabled is on.
  - Member "member-a" is signed in and has the match screen open.
  - Poll "poll-1" is configured with options option-a, option-b, option-c.
  - An ad break is already playing at scenario start (started at t-30000ms).

steps:
  - at: t+0ms
    event: ad_break_end
    expect:
      - ad-overlay is not visible.
      - player-state shows "playing".

  - at: t+0ms
    event: poll_open
    payload: { poll_id: poll-1 }
    order: both # run once with ad_break_end arriving first, once with poll_open arriving first (seq unchanged)
    expect:
      - poll-panel is visible within one frame of ad-overlay being hidden, and never while ad-overlay is visible.
      - poll-option--option-a, poll-option--option-b and poll-option--option-c are visible.
      - poll-option--option-a has focus (on tv-web, D-pad focus; on mobile, accessibility focus).
      - poll-countdown shows the time left from the server clock.
      - Exactly one poll-panel exists (no duplicate panel from a re-delivered poll_open).

  - at: t+2000ms
    action: { press: DOWN } # tv-web; on mobile the test taps poll-option--option-b directly
    expect:
      - poll-option--option-b has focus.

  - at: t+2100ms
    action: { press: OK } # mobile: tap
    expect:
      - poll-vote-status shows "Vote sent" and then "Voted". # "Voted" = vote-service answered 201, or 200 Idempotent-Replay after a retry
      - vote-service has exactly one vote from member-a for poll-1, for option-b. # checked with GET /control/votes

  - at: t+30000ms
    event: poll_close
    payload: { poll_id: poll-1 }
    expect:
      - poll-panel shows results; poll-option--* can no longer be selected.
      - Focus moves to a visible element (it is never lost).

notes: >
  live-sim emits both events with the same virtual timestamp and consecutive
  sequence numbers. The bug this guards against: a client that applies
  poll_open before ad_break_end and then hides "everything overlaying the
  player" when the ad ends, which hides the poll too. Clients must order by
  sequence number, not by arrival. With order: both, each platform test runs
  the case twice, the second time with arrival: reversed_within_tick so that
  poll_open (seq 2) arrives before ad_break_end (seq 1); the seq numbers never
  change. The scenario id is the same for both runs (see the naming rule below
  for the suffix).
```

### Checking server-side expectations

- **"Vote sent" / "Voted"**: "Vote sent" is shown while the request is in flight; "Voted" only after vote-service answered **201**, or **200 with `Idempotent-Replay: true`** after a retry with the same `Idempotency-Key`. Any other answer is not "Voted"; the server's response is authoritative (R-13).
- **"exactly one vote from member-a"**: checked with vote-service `GET /control/votes` (every accepted vote, with its idempotency key and `accepted_at_seq`), not by reading the UI.
- **Waiting**: with `wait-for-seq` (and `min_run` after a load), never with a timer.

## Element id naming rule

The **same id** is used for an element on every platform. [element-ids.md](element-ids.md) is the source of truth: every id, what it means and which platforms have it. plan-check warns when an expected result names a word that looks like an element id (it starts with `poll-`, `feed-`, `ad-`, `score-`, `match-`, `player-`, `connection-`, `app-` or is `announcer`) but is not in that list.

| platform          | where the id goes                        |
| ----------------- | ---------------------------------------- |
| tv-web            | `data-testid="poll-panel"`               |
| android (Compose) | `Modifier.testTag("poll-panel")`         |
| ios (SwiftUI)     | `.accessibilityIdentifier("poll-panel")` |

Rules:

1. Lowercase kebab-case: `<area>-<element>`, for example `poll-panel`, `poll-countdown`, `ad-overlay`, `score-bar`, `feed-item`.
2. Repeated elements add a stable key after a **double hyphen**: `poll-option--option-b`, `feed-item--evt-0042`. Use the domain key (option id, event id), never a list position.
3. Ids describe **what the element is**, not how it looks or where it sits: `poll-submit`, not `blue-button` or `bottom-right-btn`.
4. Ids are not translated and are not shown to the user; they are separate from accessibility labels, which are.
5. A new id is added to [element-ids.md](element-ids.md) in the same PR that first uses it.
6. **Focus** is checked by id: a test names the focused element by its shared id ("`poll-option--option-b` has focus"). On tv-web that is the element with D-pad focus (`document.activeElement`); on mobile, accessibility focus.
7. **`announcer`** is a polite live region on tv-web. On Android and iOS the platform announcement API may stand in for it; the id then marks where the announced text is exposed to tests.

## How platform tests reference a scenario id

plan-check reads **JUnit XML** from every platform. It only sees the test case `name` (and `classname`), so the scenario id must be in the **test name**.

| platform                           | how to write it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | example                                                        | name in JUnit XML                                   |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------- |
| tv-web (Jest, Puppeteer)           | Test title starts with the id and a colon. Reports via `jest-junit`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `test('VOTE-003: poll opens exactly as the ad break ends', …)` | `VOTE-003: poll opens exactly as the ad break ends` |
| android (JUnit, Compose, Espresso) | Test method name starts with the id, hyphen written as underscore, and the test is annotated `@Scenario("VOTE-003")`. The Gradle task `verifyScenarioNames` (part of `check`) fails when the annotation and the name disagree, a scenario test has no annotation, or the scenario does not list android. AGP writes the bare method name to the JUnit XML (the device is only in the file name).                                                                                                                                                                                                                      | `fun VOTE_003_pollOpensExactlyAsAdBreakEnds()`                 | `VOTE_003_pollOpensExactlyAsAdBreakEnds`            |
| ios (XCTest, XCUITest)             | Test method name is `test_` followed by the id with an underscore. JUnit XML is produced from the `.xcresult` bundle in CI (simulator tests, phase 4C) by `tools/xcresult-to-junit`, which writes the bare method name (xcresulttool's `test_VOTE_003_…__a()` loses its parentheses, so the `__a` / `__b` suffix stays at the end) and the test class as `classname`. `npm run ios:ui:check` (CI job ios-core) fails when a UI test's name disagrees with the scenario files or an ios scenario has no test. The Linux unit tests of `ios/Core` (phase 4A) use the same names but write to `reports/junit/ios-core/`. | `func test_VOTE_003_pollOpensExactlyAsAdBreakEnds()`           | `test_VOTE_003_pollOpensExactlyAsAdBreakEnds`       |

For scenarios that use `order: both`, add `__a` / `__b` (Android, iOS) or ` [a]` / ` [b]` (web) at the end of the name (before a parity suffix, below). **`a` is arrival `as_emitted`** (the events reach the client in seq order) and **`b` is arrival `reversed_within_tick`** (same-tick events arrive in reverse; seq unchanged). plan-check counts the scenario as implemented only when both variants are present, and as passed only when both passed. A test for such a scenario without a suffix is not counted, and plan-check warns about it.

plan-check finds the id with this rule: the first match of `([A-Z]{2,6})[-_](\d{3})` in the test name that is not preceded by a letter or digit, normalised to `<FEATURE>-<NNN>`. The platform comes from the report path (`reports/junit/<platform>/*.xml`). plan-check reads only `reports/junit/tv-web/`, `reports/junit/android/` and `reports/junit/ios/`; other folders, such as `reports/junit/live-sim/`, `reports/junit/vote-service/`, `reports/junit/smoke/`, `reports/junit/android-unit/` and `reports/junit/ios-core/`, are ignored. The last two hold unit tests of the native cores against fakes; some carry a scenario id, but they never count as a scenario implementation. A test whose id does not exist in `test-plan/scenarios/` fails plan-check, so typos are caught.

## Parity runs

A scenario that lists `parity_flags: [overlay.v2]` runs twice on a platform that has the parity harness: once as it is, once with the flag on from the start (tv-web: live-sim `POST /control/load` with `flags`, so no `flag_change` event shifts the seq numbers). The second run keeps the scenario id and adds a suffix at the very end of the name, after any `[a]` / `[b]`:

| platform | suffix                              | example                                                              |
| -------- | ----------------------------------- | -------------------------------------------------------------------- |
| tv-web   | ` [<flag>]`                         | `VOTE-003: Poll opens exactly as the ad break ends [a] [overlay.v2]` |
| android  | `__<flag with dots as underscores>` | `VOTE_003_pollOpensExactlyAsAdBreakEnds__a__overlay_v2`              |
| ios      | `__<flag with dots as underscores>` | `test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a__overlay_v2`         |

Android and iOS run the parity runs only for the scenarios that list them in `parity_platforms` (phase 7B: VOTE-003, VOTE-005, FOCUS-001, FLAG-001 and PARITY-001; CI time on the emulator and on macOS, ADR 0015). Android names its twin `<name>__overlay_v2` (a second `@Test` with the same `@Scenario`), iOS `test_<name>__overlay_v2`; on both, the parity run sets the flag at load as tv-web does.

`parity_platforms` makes them part of the implementation there: a listed platform whose default runs have no parity run for a flag is incomplete (status `missing`, detail `overlay.v2 runs missing (parity_platforms lists android)`, an error for a P0), and a parity run on a platform the field does not list is a warning (`parity-platform-not-listed`) and not counted. Without the field, parity runs are optional everywhere (phase 7A behaviour).

plan-check counts a parity run for the same scenario: never as missing, never as a second scenario. The cell passes only when the default runs and the parity runs passed (detail `1 test; overlay.v2 run passed`); a failed parity run fails the cell (`overlay.v2 [b] failed`); parity runs alone are not an implementation (the default run is required). Warnings: a parity run for a flag the scenario does not list (not counted), and a default test with no parity counterpart when the flag has runs on that platform. Each run writes a parity trace, and `npm run parity` compares the two traces of each scenario ([parity/README.md](parity/README.md)): any difference not in [parity/allowed-differences.yaml](parity/allowed-differences.yaml) fails, naming scenario, step and field.

## Active platforms and the matrix

`test-plan/plan-check.config.yaml` lists the **active platforms**: the ones whose reports must exist and are checked now (`tv-web`, `android` and `ios`). For each scenario and platform plan-check shows one status:

| status         | meaning                                                                                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| passed         | Every test for it passed (for `order: both`: [a] and [b] both passed).                                                                                                                                                |
| failed         | A test for it failed or errored.                                                                                                                                                                                      |
| skipped-only   | Its tests were all skipped. Counts as **missing**: a skipped test proves nothing.                                                                                                                                     |
| quarantined    | A valid quarantine entry covers it (below). Shown, but does not block.                                                                                                                                                |
| missing        | No test (or only one of [a]/[b]) on an active platform the scenario lists. **A P0 missing fails CI**; P1 and P2 are warnings.                                                                                         |
| planned        | The scenario lists the platform, but it is not active yet; or the scenario's `planned` field names the platform and the phase that brings it (a test there is a warning: remove the entry to count it). Not required. |
| pending        | `--validate-only`: reports were not read.                                                                                                                                                                             |
| not-applicable | The scenario does not list the platform. A test for it there is a warning.                                                                                                                                            |

plan-check also fails when an active platform has no report files at all, so a platform that did not run cannot look green.

## Quarantine

`test-plan/quarantine.yaml` lists quarantined scenario tests (docs/test-strategy.md, "Flake policy"): `{ scenario, platform, owner, expires: YYYY-MM-DD, issue }`. A quarantined test keeps running and reporting, and does not fail plan-check; the platform's own test job still fails when the test does. plan-check fails CI when an entry has no owner, no issue or no valid date, has expired (it is valid through its expiry day, UTC), names an unknown scenario, or when a P0 scenario is quarantined on every platform it lists. How to quarantine: [plan-check/README.md](plan-check/README.md#quarantine-a-test).
