# The first backfill

Ten CI records copied byte for byte from the `metrics-data` branch as the
first backfill (2026-12-21) and the first live records (2026-12-22) wrote
them. The run ids, shas and messages are this repository's own. Each one
shows something the 8B fixes (`test/unit/backfill-fixes.test.ts`) must handle:

| record                     | source, event      | what it shows                                                                                                    |
| -------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `49916360560-1`            | backfill, PR       | `pr: null` (PR #14); iOS UI tests cancelled, plan-check failed on `Artifact not found for name: junit-ios`        |
| `49916360560-2`            | backfill, PR       | `pr: null`; iOS UI tests failed (build), plan-check failed on the missing `junit-ios`                             |
| `49934533687-1`            | backfill, PR       | `pr: null`; iOS cancelled, plan-check failed on the missing `junit-ios`                                           |
| `49934533687-2`            | backfill, PR       | `pr: null`; iOS JUnit read: the FLAG-001 and FOCUS-001 failures that `labels.yaml` labels with `pr: 14`           |
| `50178712469-1`            | backfill, main     | no JUnit; the iOS job's message starts with `test_reconnectingHasNoAccessibilityIssues, failed: ... Code=-56`    |
| `50209846259-1`            | backfill, main     | no JUnit; the iOS job's message starts with `test_FLAG_001_..., failed: ... network error: The request timed out` |
| `50394157274-1`            | backfill, PR       | `pr: null` (PR #20); iOS cancelled, plan-check and parity failed on `junit-ios` and `parity-ios`                  |
| `50736549859-1`            | backfill, main     | no JUnit; FLAG-001's `app ready ... not within 20 s` in the job message                                           |
| `50946462269-1`            | live, PR #26       | iOS cancelled, plan-check and parity failed on the missing artifacts                                              |
| `50968665331-1`            | live, main         | iOS UI tests cancelled after 900 s, plan-check and parity failed on the missing artifacts                         |
