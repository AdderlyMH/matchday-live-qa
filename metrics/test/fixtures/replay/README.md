# Replay fixtures

The shapes of two incidents this project met on the macOS runner, as the
GitHub API and the record step would give them. The run ids, shas and job
ids are placeholders (the real ones were not written down before phase 8A;
`metrics/labels.yaml` uses date windows for the same reason). What is real:

- `flag-001-backfill.json`: the FLAG-001 incident: the iOS UI test job failed
  in attempts 1 and 2 with FLAG-001, the first test of the run, reporting
  `app ready (app-root, no banner, a match period): not within 20 s.` (the
  text of `MatchdayUITestCase.swift`'s wait), and passed in attempt 3 with no
  change. As a backfill sees it: the jobs of each attempt, the job logs, and
  one `junit-ios` artifact, overwritten by attempt 3.
- `junit-flag-001-failed.xml`, `junit-flag-001-passed.xml`, `junit-audit-timeout.xml`: the same incident
  and the accessibility audit timeout (`Code=-56 "Audit failed to complete in
  time."`) as JUnit from tools/xcresult-to-junit, the form a live record
  keeps. Test names and order are those of the iOS UI test suite.
