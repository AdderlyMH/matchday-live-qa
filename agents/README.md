# agents

**Phase 9.** AI agents that help with testing, and the checks that keep them honest.

What will live here:

- Agent prompts and workflows, for example: triage a failed CI run and label it product, test, environment or infra; draft a test for a reported bug; draft a missing platform test for a shared scenario.
- Labelled evaluation sets to measure each agent before it is trusted.
- CI workflows that run agents only when triggered by hand or by a PR label, on a subscription token (see [ADR 0001](../docs/adr/0001-monorepo-and-native-clients.md)).

Agent output always arrives as a PR for human review. How agents are checked is described in [docs/test-strategy.md](../docs/test-strategy.md#how-ai-agents-are-checked).
