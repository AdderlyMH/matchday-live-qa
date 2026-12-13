# chaos

**Phase 6.** Fault injection for live events.

What will live here:

- Docker Compose setups that put a fault proxy between the clients and live-sim/vote-service: added latency, dropped connections, duplicate and out-of-order messages, partitions.
- Scripted experiments, each with a hypothesis ("a member who reconnects during a vote gets exactly one counted vote"), and pass/fail checks.
- Clock-skew and kill-switch experiments driven through live-sim's test control API.

Runs nightly, not on every PR.
