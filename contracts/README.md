# contracts

**Phases 5A and 5B.** One place that says what each provider promises and what each consumer relies on, checked by tests, so a renamed field or a new enum value fails a build before any client breaks (risk R-08). Decisions: [ADR 0013](../docs/adr/0013-contracts.md). Versioning: [VERSIONING.md](VERSIONING.md).

Two providers, four consumers, seven pacts:

| Provider     | Consumers (one pact each)                                                                  |
| ------------ | ------------------------------------------------------------------------------------------ |
| live-sim     | tv-web, vote-service (it follows live-sim's feed and reads `GET /polls/:id`), android, ios |
| vote-service | tv-web, android, ios                                                                       |

## What is here

| Path                                          | What                                                                                                                                                                                                                                               | Written by                                                                                       |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `schemas/*.json`                              | JSON Schema (2020-12) of every message and HTTP answer clients read, and of the requests they send. Strict files are the provider's promise; `*.loose.json` twins (unknown fields allowed) are what a consumer may assume. Sorted keys, committed. | `npm run contracts:generate`, from the providers' zod                                            |
| `asyncapi/live-sim.yaml`, `vote-service.yaml` | AsyncAPI 3.1 for the two WebSocket channels (`GET /live` on each). Payloads `$ref` the schemas; one worked example per message and per event type, each with the provider state it comes from.                                                     | by hand                                                                                          |
| `examples/http.yaml`                          | Worked examples of the HTTP side (requests, statuses, bodies), with their provider states.                                                                                                                                                         | by hand                                                                                          |
| `pacts/tv-web-*.json`                         | tv-web's consumer pacts (Pact V4).                                                                                                                                                                                                                 | tv-web's tests (`tv-web/test/contract`, Pact JS)                                                 |
| `pacts/vote-service-live-sim.json`            | vote-service's pact with live-sim: the snapshot, resumed, every event envelope (poll_open and poll_close applied, the rest counted), `GET /polls/:id` found and not found.                                                                         | vote-service's tests (`vote-service/test/contract/live-sim.pact.test.ts`, Pact JS)               |
| `pacts/android-*.json`                        | Android's pacts.                                                                                                                                                                                                                                   | `:core`'s tests (`android/core/src/test/kotlin/.../pact`, Pact JVM 4.7.7)                        |
| `pacts/ios-*.json`                            | iOS's pacts.                                                                                                                                                                                                                                       | MatchdayCoreTests (`ios/Core/Tests/MatchdayCoreTests/Pact`, the `PactWriter` in MatchdayTestKit) |
| `provider-states.yaml`                        | Every provider state a pact or an example may name, per provider, with its params. One list, so a state means the same thing on every platform.                                                                                                    | by hand                                                                                          |
| `vendor/pact-schema-v4.json`                  | The Pact V4 JSON Schema (PactFlow, ISC), byte for byte; [vendor/README.md](vendor/README.md) says where it comes from and the two patches applied when it is loaded.                                                                               | vendored                                                                                         |
| `check-pacts-fresh.sh`                        | CI's "pacts are stale" step.                                                                                                                                                                                                                       |                                                                                                  |
| `CONTRACT_VERSION`, `CHANGELOG.md`            | The one contract version and why it changed.                                                                                                                                                                                                       | by hand                                                                                          |
| `src/`                                        | Generator, drift and compatibility checks, the Ajv validators, the pact file checks, the provider-side Pact helper, the mutation runner.                                                                                                           |                                                                                                  |

Every pact holds only what its consumer reads: type matchers for values it shows or counts, exact values for what it switches on (message and event types, poll states, error codes). Interaction descriptions and provider states are the same on every platform when the message is the same ("a poll_open event", "a vote after the poll closed"); a contracts test checks it.

The zod schemas are not copied here: the generator imports them from the providers' contract entry points, `live-sim/src/contract.ts` and `vote-service/src/contract.ts`.

## Commands (repo root, PowerShell or any shell)

```powershell
npm run contracts:generate                      # rewrite contracts/schemas from the zod schemas
npm run contracts:check                         # fail if contracts/schemas is out of date (the drift check)
npm run contracts:compat                        # classify changes against origin/main; fail without the right version bump
npm run contracts:compat -- --base <git ref>    # ... against another ref
npm run contracts:compat -- --base-dir <folder> # ... against a contracts folder on disk
npm run contracts:mutations                     # the "proof that it bites" table (ADR 0013); restores every file
npm run contracts:mutations -- --only h,j       # ... only some rows
npm run test --workspace @matchday/contracts    # drift, examples, AsyncAPI parser, compat rules, pact files

# Regenerate one platform's pacts (each writes only its own files)
npm run test --workspace @matchday/tv-web       # tv-web-*.json (with the rest of tv-web's tests)
npm run test --workspace @matchday/vote-service # vote-service-live-sim.json (with the rest of vote-service's tests)
npm run android:test:pacts                      # android-*.json (Gradle; a JDK 17 or newer)
npm run ios:test:pacts                          # ios-*.json (Docker, swift:6.3.3)

# Provider verification of every pact in contracts/pacts (in live-sim/, then in vote-service/)
npx jest test/contract
npx jest test/contract/provider.test.ts
```

## What checks what

| Check                        | Where (CI job)                                                                                      | Fails when                                                                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drift                        | `contracts` tests, `contracts:check` (`contracts`, `node`)                                          | a zod schema changed and `contracts/schemas` was not regenerated                                                                                         |
| Examples                     | `contracts` tests, Ajv 2020 (`contracts`, `node`)                                                   | an example does not validate; a strict schema accepts an unknown field, or a loose one refuses it                                                        |
| AsyncAPI                     | `contracts` tests, `@asyncapi/parser` (`contracts`, `node`)                                         | a document is invalid, or a `$ref` does not resolve                                                                                                      |
| Compatibility                | `contracts:compat` (`contracts`)                                                                    | a change needs a bigger version bump, or the changelog has no section for the version                                                                    |
| Pact files                   | `contracts` tests, `test/pact-files.test.ts` (`contracts`, `node`)                                  | a pact is not valid Pact V4, a pact is missing or misnamed, a provider state is unknown or has other params, one description means two things            |
| Consumer pact (per platform) | tv-web, vote-service (`node`); android `:core` (`android-unit`); ios MatchdayCoreTests (`ios-core`) | the client's decoder, client or store no longer does what the test asserts with the message it relies on                                                 |
| Pacts are stale              | `check-pacts-fresh.sh` after the tests (`node`, `android-unit`, `ios-core`)                         | a pact in git differs from what that platform's tests wrote                                                                                              |
| Provider verification (Pact) | `live-sim/test/contract`, `vote-service/test/contract` (`contracts`, `node`)                        | the real provider, in the interaction's state, does not send what a consumer pact needs; a consumer's pact is missing; a provider state cannot be set up |
| Provider examples            | same                                                                                                | the real provider does not send a documented example's shape, or sends something its strict schema refuses                                               |

The `contracts` CI job runs on every pull request and push to main (the workflow has no path filter), so a change to only a pact or a schema runs it. It runs drift; compat (against `origin/<base>` on a pull request, and against main before the push on main); the contracts tests; and the verification of all seven pacts by both providers. It uploads the verifier output when it fails. plan-check does not depend on it.

## Running what CI runs, locally

Run these from the repo root, in PowerShell or any shell. Docker Desktop must be running for the iOS steps, and a JDK (17 or newer) must be installed for Android. The order matters: each platform's tests rewrite its own pacts first, then the providers verify all of them.

```powershell
npm ci

# node job
npm run lint
npm run typecheck
npm run build
npm run test:ci                      # every workspace; tv-web and vote-service rewrite their pacts
npm run plan-check -- --validate-only

# android-unit job (the Gradle tasks CI runs, through the wrapper); rewrites android-*.json
node android/run-gradle.mjs spotlessCheck lint test jacocoTestCoverageVerification verifyScenarioNames verifyNoFixedSleeps assembleDebug assembleDebugAndroidTest --console=plain

# ios-core job (Docker, the same swift:6.3.3 image)
npm run ios:lint
npm run ios:ui:check
npm run ios:test                     # core, network layer and app model, coverage gates; rewrites ios-*.json

# "pacts are stale" (each job's last check): no output means the pacts in git are what the tests wrote
git status --short contracts/pacts

# contracts job
npm run contracts:check
npm run contracts:compat             # against origin/main (git fetch first)
npm run test --workspace @matchday/contracts
cd live-sim; npx jest test/contract; cd ..
cd vote-service; npx jest test/contract/provider.test.ts; cd ..
```

## Adding a consumer

1. Write its consumer tests with the official Pact library of its platform where one exists (Pact JS, Pact JVM), or with `PactWriter` (MatchdayTestKit) in Swift. They write `contracts/pacts/<consumer>-<provider>.json`, from scratch, and only their own files.
2. Use the provider states in `provider-states.yaml` (add one there and to the provider test if none fits), and tv-web's interaction description when the message is the same.
3. Add the consumer to `EXPECTED_CONSUMERS` in `src/pact-files.ts`: the provider tests then require its pact.
4. Add a "pacts are stale" step after the CI step that runs the tests.
