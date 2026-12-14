# docs

**Phase 0 (foundation), kept up to date in every phase.** Last update: phase 2C (tv-web end-to-end suite).

- [test-strategy.md](test-strategy.md): goals, quality bar, test layers, CI cadence, flake policy, shared test plan, agent checks.
- [risk-register.md](risk-register.md): risks for live features and how each one is tested.
- [not-tested.md](not-tested.md): what is deliberately out of scope, and what the project does instead.
- [adr/](adr/): architecture decision records.
  - [0001](adr/0001-monorepo-and-native-clients.md): monorepo with native Kotlin and Swift clients.
  - [0002](adr/0002-live-sim-stack.md): live-sim stack (npm workspaces, TypeScript, Fastify, zod, Jest with @swc/jest, ESLint).
  - [0003](adr/0003-vote-service-design.md): vote-service design (following live-sim, voting and idempotency rules, R-13 commit rule, file store, tally push, control API, Docker).
  - [0004](adr/0004-tv-web-design.md): tv-web design (logic outside React, same-origin proxy, poll config before poll_open, one batch per frame, reconnect rules, server clock, idempotent voting, D-pad focus model, overlay interface).
  - [0005](adr/0005-plan-check.md): plan-check (scenario validation, the id rule, active platforms and the planned status, statuses and exit rules, quarantine, outputs, validate-only in CI).
  - [0006](adr/0006-e2e-harness.md): tv-web end-to-end harness (shared stack and serial run, switchable proxy instead of browser offline mode, recorder invariants, failure artifacts, no retries yet).

Per-part docs live next to the code:

- [live-sim/README.md](../live-sim/README.md): endpoints, env vars, scenario format, how a test recreates a live moment.
- [vote-service/README.md](../vote-service/README.md): endpoints, voting rules, tally messages, file store, running with and without Docker.
- [tv-web/README.md](../tv-web/README.md): running the TV client, query settings, D-pad keys, element ids, architecture, tests.
- [tv-web/e2e/README.md](../tv-web/e2e/README.md): the end-to-end suite: running it (headless or visible), the harness, recorder invariants, the network switch, adding a scenario test, reading failure artifacts.
- [test-plan/README.md](../test-plan/README.md): the shared scenarios (VOTE, SYNC, FLAG, FOCUS, AXE) and how they are checked.
- [test-plan/FORMAT.md](../test-plan/FORMAT.md): the scenario format, actions, id rules, active platforms and quarantine.
- [test-plan/element-ids.md](../test-plan/element-ids.md): the shared element ids and what each one means.
- [test-plan/plan-check/README.md](../test-plan/plan-check/README.md): running plan-check, flags, exit codes, the matrix, adding a scenario, quarantining a test.
- [img/tv-web-poll.png](img/tv-web-poll.png): tv-web with a poll open (VOTE-003 moment, real stack).
