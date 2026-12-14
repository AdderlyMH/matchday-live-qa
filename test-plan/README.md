# test-plan

**Phase 2.** The shared, platform-neutral test plan.

- [element-ids.md](element-ids.md): the shared element ids (phase 2A).

What will live here:

- One YAML file per scenario (for example `scenarios/VOTE-003.yaml`), in the format described in [FORMAT.md](FORMAT.md).
- **plan-check**: a CI step that reads every scenario and the JUnit XML reports from tv-web, android and ios, builds a scenario × platform matrix, and fails the build when a P0 scenario has no test on any platform it lists.

Owned jointly by all client teams; the QA lead approves changes.
