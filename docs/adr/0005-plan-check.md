# ADR 0005: plan-check

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

The test strategy describes every live behaviour once, as a platform-neutral scenario, and asks each platform to implement it as a test carrying the scenario id. Without a tool that rule is only a convention: a renamed test, a typo in an id, a skipped test or a platform that never ran can all look green. Phase 2B writes the first scenario files and the tool that holds the plan together. Only tv-web exists today; Android and iOS come in phases 3 and 4, and their scenarios must be listed now without failing CI.

## Decision

1. **A workspace, not a script.** `test-plan/plan-check` (`@matchday/plan-check`): Node 24, strict TypeScript, zod for every input, `yaml`, `fast-xml-parser` for JUnit, Jest with `@swc/jest`, the same lint and coverage bar (85 % lines and branches) as the services. Root script `npm run plan-check` builds it and runs the CLI.

2. **Scenario files are validated, not trusted.** zod schemas follow FORMAT.md field by field and reject unknown fields; checks against the repo come from the repo itself: risk ids from the risk register's table, live-sim scenario files from `live-sim/scenarios`, element ids from `element-ids.md`. Every error names the file and the field. plan-check keeps its own copy of live-sim's event types, and a unit test compares it with live-sim's source, so drift fails the tests without making plan-check depend on a built live-sim.

3. **Actions are a closed list.** FORMAT.md listed member actions only; the new scenarios also need test controls (vote-service `fail-next`, live-sim `inject/disconnect` and `inject/duplicate`), `launch` for a late join, and holding the member's vote requests on the client side (the only exact way to send a vote after the close without changing services, for VOTE-004). All are listed in FORMAT.md, "Actions", and validated, so a typo fails.

4. **The id rule is exactly FORMAT.md's.** `([A-Z]{2,6})[-_](\d{3})`, first match, not preceded by a letter or digit. A consequence: ids may not contain digits, so the accessibility scenario is `AXE-001`, not `A11Y-001`. `order: both` needs ` [a]`/` [b]` (web) or `__a`/`__b` (mobile); `a` is arrival `as_emitted`, `b` is `reversed_within_tick`.

5. **Active platforms.** `plan-check.config.yaml` lists the platforms whose reports must exist (`[tv-web]` in phase 2; `[tv-web, android]` since phase 3C, ADR 0009). A listed but inactive platform is `planned`, never `missing`, so the full plan can be written before every client exists. An active platform with no reports fails: a platform that did not run cannot look green.

6. **Statuses and what fails.** Per cell: passed, failed, skipped-only, quarantined, missing, planned, pending (`--validate-only`), not-applicable. Errors: an invalid scenario, an unknown id in a report, a P0 missing (skipped-only counts as missing) on an active platform it lists, no reports for an active platform, an unreadable report, a bad or expired quarantine entry, a P0 quarantined on every platform it lists. A failed test is shown but is not a plan-check error: the job that ran it already fails.

7. **Quarantine is data with an owner and an end.** `test-plan/quarantine.yaml` entries need a scenario, platform, owner, issue and a `YYYY-MM-DD` expiry; an entry is valid through its expiry day (UTC). The quarantined cell keeps its underlying result in the detail.

8. **Outputs for people.** A console table (ASCII, fine in Windows PowerShell), `reports/plan-check/matrix.md` (one symbol and word per cell, appended to the GitHub job summary) and `matrix.json` for later tooling (metrics, phase 8).

9. **CI today runs `--validate-only`** in the Node job, after the tests: there are no end-to-end reports until phase 2C, and that job has no browser or Docker. The full check joins CI with the Puppeteer job in 2C. **Update (phase 3C):** the full check now runs in its own job, `plan-check`, after the tv-web and Android end-to-end jobs, on both platforms' reports (ADR 0009); the node job keeps `--validate-only`.

## Consequences

- A broken scenario file fails the unit tests too: one test runs `--validate-only` on the real repo and pins the agreed list of scenarios.
- The element-id check is a heuristic warning (words with a known area prefix); poll ids from the scenario's live-sim file are exempt. It catches typos, not every misuse.
- A page reload while a vote is unanswered makes a new idempotency key on tv-web; the plan relies on vote-service's one-vote-per-member rule for that case (risk register, R-03).
- Scenario steps describe what a platform test checks; plan-check cannot check that a test does what its steps say. Review does.
