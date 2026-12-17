# contracts

**Phase 5A.** One place that says what each provider promises and what each consumer relies on, checked by tests, so a renamed field or a new enum value fails a build before any client breaks (risk R-08). Decisions: [ADR 0013](../docs/adr/0013-contracts.md). Versioning: [VERSIONING.md](VERSIONING.md).

## What is here

| Path                                          | What                                                                                                                                                                                                                                               | Written by                                            |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `schemas/*.json`                              | JSON Schema (2020-12) of every message and HTTP answer clients read, and of the requests they send. Strict files are the provider's promise; `*.loose.json` twins (unknown fields allowed) are what a consumer may assume. Sorted keys, committed. | `npm run contracts:generate`, from the providers' zod |
| `asyncapi/live-sim.yaml`, `vote-service.yaml` | AsyncAPI 3.1 for the two WebSocket channels (`GET /live` on each). Payloads `$ref` the schemas; one worked example per message and per event type, each with the provider state it comes from.                                                     | by hand                                               |
| `examples/http.yaml`                          | Worked examples of the HTTP side (requests, statuses, bodies), with their provider states.                                                                                                                                                         | by hand                                               |
| `pacts/tv-web-*.json`                         | tv-web's consumer pacts (Pact V4): only the fields tv-web reads, with type matchers, and exact values for what it switches on.                                                                                                                     | tv-web's consumer tests (`tv-web/test/contract`)      |
| `CONTRACT_VERSION`, `CHANGELOG.md`            | The one contract version and why it changed.                                                                                                                                                                                                       | by hand                                               |
| `src/`                                        | Generator, drift and compatibility checks, the Ajv validator, the provider-side Pact helper.                                                                                                                                                       |                                                       |

The zod schemas are not copied here: the generator imports them from the providers' contract entry points, `live-sim/src/contract.ts` and `vote-service/src/contract.ts`.

## Commands (repo root, PowerShell or any shell)

```powershell
npm run contracts:generate                      # rewrite contracts/schemas from the zod schemas
npm run contracts:check                         # fail if contracts/schemas is out of date (the drift check)
npm run contracts:compat                        # classify changes against origin/main; fail without the right version bump
npm run contracts:compat -- --base <git ref>    # ... against another ref
npm run contracts:compat -- --base-dir <folder> # ... against a contracts folder on disk
npm run contracts:mutations                     # the "proof that it bites" table (ADR 0013); restores every file
npm run test --workspace @matchday/contracts    # drift, examples, AsyncAPI parser, compat rules
```

## What checks what

| Check                        | Where                                                  | Fails when                                                                                                 |
| ---------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Drift                        | `contracts` tests, `contracts:check`                   | a zod schema changed and `contracts/schemas` was not regenerated                                           |
| Examples                     | `contracts` tests (Ajv 2020)                           | an example does not validate; a strict schema accepts an unknown field, or a loose one refuses it          |
| AsyncAPI                     | `contracts` tests (`@asyncapi/parser`)                 | a document is invalid, or a `$ref` does not resolve                                                        |
| Compatibility                | `contracts:compat`                                     | a change needs a bigger version bump, or the changelog has no section for the version                      |
| Consumer pact                | `tv-web/test/contract`                                 | tv-web's decoder, reducer or API no longer does what the test asserts with the message it relies on        |
| Provider verification (Pact) | `live-sim/test/contract`, `vote-service/test/contract` | the real provider, in the interaction's state, does not send what a consumer pact needs                    |
| Provider examples            | same                                                   | the real provider does not send a documented example's shape, or sends something its strict schema refuses |

## Adding a consumer

Write its consumer tests with `@pact-foundation/pact` (`PactV4`), writing `contracts/pacts/<consumer>-<provider>.json`. Use the provider states the provider tests already know (the `x-provider-states` in the AsyncAPI documents and `examples/http.yaml`), or add one to the provider test. The provider tests pick up every pact in `contracts/pacts` for their provider. android and ios join in phase 5B.
