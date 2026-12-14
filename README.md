# matchday-live-qa

**Matchday Live** is an invented live-sports companion app, built to show senior SDET work on a live, cross-platform product. A simulated match server with a virtual clock drives a 10-foot TV web app, a native Android app and a native iOS app, with live polls on top. The focus is the tests: one shared scenario plan implemented on every platform, a CI check that fails when a P0 scenario is missing on any platform, contract and chaos testing for live events, a strict flake policy, and AI agents that are measured before they are trusted.

> **Work in progress.** Status: Phase 0 done (strategy, risks, skeleton). Phase 1A done: [live-sim](live-sim/README.md), the simulated match server with a virtual clock and test control API. Phase 1B done: [vote-service](vote-service/README.md), idempotent voting with live tallies, plus Docker Compose and a smoke suite. Next: tv-web (phase 2).

Start with the [test strategy](docs/test-strategy.md).
