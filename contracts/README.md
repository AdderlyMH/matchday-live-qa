# contracts

**Phase 5.** The message and API contracts between the parts.

What will live here:

- Schemas for live-sim events (WebSocket messages) and the vote-service HTTP API.
- Consumer-driven contract tests: each client team publishes what it expects, and the provider builds verify against it. When a partner team changes a message format, the provider build fails before any client breaks.
- Versioning rules and a compatibility check that runs on every PR.
