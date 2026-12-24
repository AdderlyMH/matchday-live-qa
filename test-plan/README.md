# test-plan

**tv-web, Android and iOS implement every scenario that lists them**; the full plan-check runs in CI on the reports of all three. The shared, platform-neutral test plan: every live behaviour is described once and implemented as a test on each platform it targets.

- [FORMAT.md](FORMAT.md): the scenario file format, the actions, the element id rule, how tests carry scenario ids, active platforms and quarantine.
- [element-ids.md](element-ids.md): the shared element ids, the source of truth for every platform.
- [scenarios/](scenarios/): one YAML file per scenario.
- [plan-check/](plan-check/README.md): validates the scenarios and builds the scenario × platform matrix from JUnit reports; fails CI when the plan is broken.
- [parity/](parity/README.md) (phase 7A): migration parity: the trace format, the comparer (`npm run parity`) and [allowed-differences.yaml](parity/allowed-differences.yaml), the only differences allowed between overlay v1 and v2.
- [plan-check.config.yaml](plan-check.config.yaml): the active platforms (tv-web, android and ios) and the reports folder.
- [quarantine.yaml](quarantine.yaml): quarantined scenario tests, each with an owner, an issue and an expiry date (empty).

## Scenarios

| id | priority | platforms | risks | what it checks |
| --- | --- | --- | --- | --- |
| [VOTE-001](scenarios/VOTE-001.yaml) | P0 | tv-web, android, ios | R-03 | A member votes once; counted once; "Vote sent" then "Voted"; no second option. |
| [VOTE-002](scenarios/VOTE-002.yaml) | P0 | tv-web, android, ios | R-03 | The answer is lost; the retry with the same key ends on "Voted", counted once. |
| [VOTE-003](scenarios/VOTE-003.yaml) | P0 | tv-web, android, ios | R-01, R-04 | The poll opens in the tick the ad break ends, in both arrival orders. |
| [VOTE-004](scenarios/VOTE-004.yaml) | P1 | tv-web, android, ios | R-13 | A vote that arrives after the close is not counted and the member is told. |
| [VOTE-005](scenarios/VOTE-005.yaml) | P0 | tv-web, android, ios | R-01 | A poll that opens during an ad break stays hidden until the ad ends. |
| [SYNC-001](scenarios/SYNC-001.yaml) | P0 | tv-web, android, ios | R-02 | Opening the app mid-match: right score, period and feed; nothing replayed. |
| [SYNC-002](scenarios/SYNC-002.yaml) | P0 | tv-web, android, ios | R-03, R-04 | A dropped connection: the banner, then the missed events once and in order. |
| [SYNC-003](scenarios/SYNC-003.yaml) | P1 | tv-web, android, ios | R-04 | A duplicated event shows once and scores once. |
| [FLAG-001](scenarios/FLAG-001.yaml) | P0 | tv-web, android, ios | R-06 | The polls kill switch hides an open poll at once and blocks voting. |
| [FOCUS-001](scenarios/FOCUS-001.yaml) | P0 | tv-web, android, ios | R-11 | Focus through poll open, Up/Down, Back, close and dismiss; never lost. |
| [AXE-001](scenarios/AXE-001.yaml) | P1 | tv-web | R-11 | No accessibility violations (contrast included) in five states. |
| [PARITY-001](scenarios/PARITY-001.yaml) | P0 | tv-web, android, ios | R-07, R-06, R-01 | overlay.v2 flips v1 → v2 → v1 during an ad break with a poll waiting: nothing a member sees changes, the poll opens as the ad ends, focus moves once. |

Every scenario that lists tv-web also has `parity_flags: [overlay.v2]` (phase 7A): on tv-web it runs a second time with the overlay rewrite on, as `<title> [overlay.v2]`, and `npm run parity` compares the two runs ([FORMAT.md](FORMAT.md#parity-runs)).

The tv-web tests for these scenarios (Puppeteer, against live-sim and vote-service in Docker) are in [tv-web/e2e](../tv-web/e2e/README.md) ; the Android ones in `android/app/src/androidTest` ([README](../android/README.md#instrumented-tests-phase-3b)), the iOS ones in `ios/MatchdayLive/UITests` ([README](../ios/README.md#ui-tests-phase-4c)).

```powershell
npm run plan-check -- --validate-only   # check the plan (no reports needed)
npm run plan-check                      # full check against reports/junit/<platform>/
```

Owned jointly by all client teams; the QA lead approves changes. (Roles: one person built every part, and GitHub requires no approval.)
