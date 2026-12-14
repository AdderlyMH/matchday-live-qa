# docs

**Phase 0 (foundation), kept up to date in every phase.** Last update: phase 1A (live-sim).

- [test-strategy.md](test-strategy.md): goals, quality bar, test layers, CI cadence, flake policy, shared test plan, agent checks.
- [risk-register.md](risk-register.md): risks for live features and how each one is tested.
- [not-tested.md](not-tested.md): what is deliberately out of scope, and what the project does instead.
- [adr/](adr/): architecture decision records.
  - [0001](adr/0001-monorepo-and-native-clients.md): monorepo with native Kotlin and Swift clients.
  - [0002](adr/0002-live-sim-stack.md): live-sim stack (npm workspaces, TypeScript, Fastify, zod, Jest with @swc/jest, ESLint).

Per-part docs live next to the code, for example [live-sim/README.md](../live-sim/README.md) (endpoints, env vars, scenario format, how a test recreates a live moment).
