# matchday-live-qa

**Matchday Live** is an invented live-sports companion app, built to show senior SDET work on a live, cross-platform product. A simulated match server with a virtual clock drives a 10-foot TV web app, a native Android app and a native iOS app, with live polls on top. The focus is the tests: one shared scenario plan implemented on every platform, a CI check that fails when a P0 scenario is missing on any platform, contract and chaos testing for live events, a strict flake policy, and AI agents that are measured before they are trusted.

> **Work in progress.** Status: Phase 0 done (strategy, risks, skeleton). Phase 1A done: [live-sim](live-sim/README.md), the simulated match server with a virtual clock and test control API. Phase 1B done: [vote-service](vote-service/README.md), idempotent voting with live tallies, plus Docker Compose and a smoke suite. Phase 2A done: [tv-web](tv-web/README.md), the 10-foot TV client with D-pad focus, live polls and idempotent voting. Phase 2B done: the [shared test plan](test-plan/README.md) (ten scenarios) and [plan-check](test-plan/plan-check/README.md), which validates the plan and builds the scenario × platform matrix. Next: tv-web end-to-end tests with Puppeteer (phase 2C).

Start with the [test strategy](docs/test-strategy.md).
