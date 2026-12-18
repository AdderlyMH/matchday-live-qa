# ADR 0013: contracts (generated schemas, AsyncAPI, Pact, the compatibility check)

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Risk R-08: a partner team changes a message format (a renamed field, a new enum value) and clients break in production. live-sim and vote-service already describe what they send and receive with zod (vote-service's `messages.ts` was written to become a contract), and every client parses loosely: unknown fields and unknown event types are ignored. Nothing ties the two sides together: a provider can rename a field, all its own tests pass, and the first sign is a client that silently stops showing polls. Phase 5A adds one place, `contracts/`, that says what each provider promises and what each consumer relies on, checked by tests, so such a change fails a build first. tv-web is the first consumer; Android and iOS follow in 5B.

## Decision

1. **What a contract is here.** Three things, each with one job:
   - **The provider's promise**: a JSON Schema per message, HTTP answer and request, generated from the provider's zod schemas (`contracts/schemas`). Strict for what the provider sends (exactly these fields), plus a loose twin (`*.loose.json`, unknown fields allowed) for what a consumer may assume.
   - **The documentation**: AsyncAPI 3.1 for the two WebSocket channels (`contracts/asyncapi`), hand-written and small, payloads `$ref` the generated schemas, one worked example per message and per event type; HTTP examples in `contracts/examples/http.yaml`.
   - **The consumer's needs**: Pact V4 pacts written by the consumer's tests (`contracts/pacts`), holding only the fields that consumer reads.

2. **Generated from zod, never copied.** The generator imports the schemas through a small public entry point per provider, `live-sim/src/contract.ts` and `vote-service/src/contract.ts`, each unit-tested against real server output (`test/unit/contract.test.ts`). vote-service's schemas already existed; the two 409 bodies are narrowed from `ErrorBodySchema` with `.extend`. live-sim only had zod for scenario input, so `live-sim/src/server/wire.ts` builds the wire schemas from the existing pieces (payload schemas, keys, team and poll schemas, now exported) and ties each to the TypeScript type the code sends with a compile-time check (both ways assignable), so the schema and the code cannot drift without a type error. The `/live` query schema moved to its own module and carries `dependentRequired` (since and run together) as zod metadata, so the generated schema says what the refinement enforces. Generation uses zod's own `toJSONSchema` (draft 2020-12): `output` for what a provider sends, `input` for what a client sends (before transforms: the query's strings). Files are written with sorted keys (and sorted `required`), two-space indent and LF, and each carries `x-contract` (provider, transport, direction, variant). No provider behaviour changed: the only edits to live-sim, vote-service and tv-web code are exports, moved constants (`CLOCK_MODES`, `POLL_LIFECYCLES`, `SNAPSHOT_POLL_STATES`, `EventIdSchema`) and test configuration.

3. **Drift check.** A contracts test (and `npm run contracts:check`) regenerates every schema and fails if `contracts/schemas` differs, naming each file and "run npm run contracts:generate". CRLF checkouts are not drift.

4. **Strict provider, loose consumer.** A test validates every worked example with Ajv (2020-12, strict mode) against its strict schema, then adds an unknown field at every level: the strict schema must refuse each one and the loose twin accept it. Records (`counts`, `flags`, headers) take any key by design and are skipped. Consumer pacts use type matchers for values tv-web shows or counts, and exact values only for what it switches on (message type, event type, poll state, error code), so a pact never pins a value the consumer does not branch on.

5. **AsyncAPI and Pact have different jobs.** AsyncAPI describes the whole channel for people and tools; the official parser (`@asyncapi/parser` 3.6.6, which works on Node 24) checks it in a test, with two broken copies proving the parser bites (a `$ref` to a missing schema; an operation on a missing channel). Pact describes what one consumer relies on, and is what the provider build verifies. Findings while wiring the parser:
   - It validates payload schemas only for the formats it has a schema parser for: draft-07 (and AsyncAPI's own). With `application/schema+json;version=draft-2020-12`, or any unknown format, it accepts the payload without looking at it. The documents therefore declare `draft-07`. Our schemas carry `$schema` 2020-12 but use only keywords with the same meaning in draft-07, except `dependentRequired` (the query only), which draft-07 ignores; Ajv 2020 is the validator of record.
   - It does not check examples against their payload schema; the Ajv test does.
   - AsyncAPI 3.1 allows `x-` extensions on a message but not on a message example, so each message lists its examples' provider states in `x-provider-states`, keyed by example name.

6. **Provider verification with Pact's own verifier.** `@pact-foundation/pact` 17.1.4 (pact-core 20.2.0, Rust FFI) works with plain Node 24 on Windows, so live-sim and vote-service run Pact's `Verifier` with both `providerBaseUrl` (HTTP interactions against the real server) and `messageProviders` (asynchronous messages), one verification per pact file in `contracts/pacts` for that provider. Every message is built by the real code path in the interaction's provider state, never copied from the pact: live-sim loads `full-match-demo`, moves the virtual clock and records what a real `GET /live` socket receives; vote-service runs a real stack (live-sim and vote-service in-process), opens and closes poll-1 through live-sim, casts votes over HTTP and records what its tally hub pushes. A failure is rewritten from Pact's JSON report to name the consumer, the interaction, its state and each mismatch path. Pact's verifier also prints its own report to the test output, and its proxy (`http-proxy`) prints a Node `DEP0060` deprecation warning; both are noise, not failures. `PACT_DO_NOT_TRACK=true` is set before Pact loads, so pact-core sends no usage telemetry.

7. **The provider verifies its own documented examples.** A pact holds only what a consumer reads, so a change to a field no consumer reads yet passes Pact. Each provider's contract test therefore also replays every worked example from the real code path in its `x-provider-state` and requires the same shape (the same keys at every depth, the same JSON types, the same value for `type`, `state` and `error`) and a valid strict schema. This is what catches mutation (e) below.

8. **Pact files are deterministic and complete.** Each consumer test file deletes its pact before writing it, so a removed interaction does not linger; Pact writes interactions sorted by description and no timestamps or random ids. Two runs give byte-identical files.

9. **The versioning rule** (`contracts/VERSIONING.md`, `npm run contracts:compat`). One `CONTRACT_VERSION` for all contracts. Every change between the base and the working tree is classified by direction: for a sent message narrowing is safe and widening is not; for a request the reverse. Breaking: a removed or renamed property, a widened sent type, a narrowed request, a property that became optional on a sent message or required on a request. A new enum value or event type on a sent message is listed as **needs consumer check** and counts as breaking for the version. Compatible: a new optional property, a narrowed sent type, a widened request. A breaking change needs a major bump, a compatible one a minor bump, and every bump needs a `## <version>` changelog section. A base with no contracts (today's `origin/main`) is the initial version, and compat says so. Each rule has a before/after unit test in both directions.

   One deliberate difference from a naive rule: **"became required" on a sent message is compatible**, because the provider now always sends a field it sometimes sent. It is breaking on a request.

10. **No CI job yet.** The checks run inside each workspace's `npm run test` (drift, examples, AsyncAPI, consumer pacts, provider verification), so the existing Node CI job runs them; `contracts:compat` as its own job, Android and iOS pacts come in 5B.

## Proof that it bites

`npm run contracts:mutations` (`contracts/src/cli/mutations.ts`) applies each change below to the provider source, runs every check, records which failed, and restores every file. A partner's change is modelled whole: the zod schema, the code that sends it and the scenario files that feed it. Steps: the drift check; then `contracts:generate` (what the partner does after the drift message); compat against the pre-mutation contracts with no version bump; tv-web's consumer pact tests; the providers' contract tests (Pact verification and documented examples). **FAILS** means the check caught the change.

Run twice on 2026-12-17 (Windows 11, Node 24.21.0): the same checks failed in both runs. The two reports differ only in the order of the failed test names, which the runner now sorts.

| Mutation | drift | compat | consumer pact (tv-web) | provider: Pact verification | provider: documented examples |
|---|---|---|---|---|---|
| (a) live-sim renames `payload.poll_id` to `payload.pollId` in poll_open (schema, scenarios, reducer, engine) | **fails** | **fails**: BREAKING property-renamed `event[type=poll_open].payload.poll_id` -> `pollId`, needs a major bump | passes | **fails**: live-sim, pact with tv-web, `$.event.payload` missing `poll_id` | **fails**: live-sim `event/poll_open`; vote-service `pollState/opened` (vote-service, a consumer of live-sim, no longer opens the poll) |
| (b) vote-service renames `counts` to `votes` in tally (schema and tally hub) | **fails** | **fails**: BREAKING property-renamed `counts` -> `votes` | passes | **fails**: vote-service, pact with tv-web, "a tally after a vote" missing `counts` | **fails**: `tally/after-a-vote`, `tally/final` |
| (c) live-sim adds event type `goal_disallowed` (schema, wire, parser, reducer) | **fails** | **fails**: NEEDS CONSUMER CHECK enum-value-added `event.type` "goal_disallowed", needs a major bump | passes | passes | passes |
| (d) live-sim makes `scorer` required in goal | **fails** | **fails**: compatible became-required `event[type=goal].payload.scorer`, needs a minor bump | passes | passes | passes |
| (e) vote-service drops `final` from the last tally | passes | passes | passes | passes | **fails**: `tally/final`, `$: missing key final` |

Reading the table:

- **The consumer pact column always passes, and should**: a provider change does not change tv-web's code or its pact (the runner checks the pact files stay byte-identical). The consumer pact fails when tv-web changes what it reads; the provider column is where a provider change meets it.
- **(c) and (d) pass Pact and the examples, and should**: tv-web ignores unknown event types and does not need `scorer`, and full-match-demo never emits `goal_disallowed`. Drift and compat catch them; compat puts (c) in front of a person ("needs consumer check", major bump) because Android and iOS are not in a pact yet. (c) also fails the contracts test "every live-sim event type has an event example" and plan-check's event-type drift test.
- **(e) was the change nothing caught at first**: `final` is optional in the schema, so drift and compat see nothing, and no consumer reads it, so Pact passes. Decision 7 (the provider replays its documented examples) is the fix: the final-tally example now fails with `missing key final`. vote-service's own tally-hub, tally-push and burst tests fail too.
- **(a) also shows a gap**: vote-service, which follows live-sim, broke (its poll never opens) and only an example check noticed. vote-service needs its own consumer pact with live-sim (5B).
- The runner's first run had two problems, both fixed before these two runs. It overrode vote-service's Jest ignore list, so the smoke suite (which needs a running stack) ran and failed: an `infra` false failure from the runner. The vote-service provider test waited for `final: true`, so (e) hung until the Jest timeout and the shared stack failed unrelated examples: `test`. Each provider test now gets its own server or stack, and that wait ends on the first tally after poll_state closed.

## Consequences

- Positive:
  - A renamed or removed field, a type change or a new event type fails at least two independent checks, in the provider's own build, before any client sees it.
  - The schemas cannot drift from the code: the zod schemas are tied to the TypeScript types the code sends, the files to the zod schemas, and the examples to the real code paths.
  - tv-web's pacts double as executable documentation of what it relies on, and of what it does not (for example `final`).
- Negative:
  - Pact's native library is a large install (pact-core per platform) and its verifier needs a free local port per run.
  - The examples' shape check is deliberately strict (exact key sets): a new optional field needs its example updated, which is the provider documenting its promise.
  - One version for all contracts: a breaking change in vote-service bumps live-sim's contracts too.
- Limits:
  - **No broker and no can-i-deploy**: pacts are committed files, verified against the working tree; there are no deployed versions to record (not-tested.md).
  - **Consumers today: tv-web only.** Android (`:core`) and iOS (MatchdayCore) decode the same messages and come in 5B. vote-service is itself a consumer of live-sim (`GET /live`, `GET /polls/:id`, with loose schemas in `messages.ts`) and has no pact yet: mutation (a) shows why it should.
  - **The AsyncAPI documents describe only the WebSocket side.** The HTTP side is covered by the generated schemas, `examples/http.yaml` and the pacts, not by an OpenAPI document.
  - Close codes are schemas (`*.ws.close-code.json`, 4001 only) and AsyncAPI text; no consumer pact can express a close code.
  - `contracts:compat` compares strict schemas structurally; a change it does not understand is reported as an unrecognised change and counted as breaking, to be reviewed by hand.

## Alternatives considered

- **Hand-written JSON Schema or AsyncAPI-first, generating zod.** Two sources of truth, or a code generator in each provider. zod already validates at runtime; generating from it keeps one.
- **A small verifier of our own instead of Pact's.** Not needed: Pact's verifier works with plain Node 24, handles V4 messages and HTTP in one run, and its matchers are the ones the consumer wrote.
- **Pact only, no schemas.** Pacts cover what today's consumers read, not what the provider promises; the compatibility check and the strict/loose test need the full schemas.
- **A single "server message" union schema per channel.** One file per message keeps the compat report readable and lets AsyncAPI reference each message on its own.

## Phase 5B: every consumer in a pact (appended 2026-12-17)

What changed against the decisions above (5A is left as written; where they differ, this section is current):

- **Consumers.** Seven pacts in `contracts/pacts`, one per consumer and provider. vote-service is now a consumer of live-sim (`vote-service-live-sim.json`, 15 interactions, written by `vote-service/test/contract/live-sim.pact.test.ts` through the real `LiveSimLink`, `VoteEngine` and `HttpPollConfigSource`). Android writes its pacts with **Pact JVM 4.7.7** (`au.com.dius.pact:consumer`, pinned in `libs.versions.toml`); it works in the existing `:core` unit tests (JDK 21 in CI), so no fallback writer was needed. iOS has no Pact library that builds on Linux, so its pacts come from **our own V4 writer** in MatchdayTestKit (`PactWriter.swift`), with its own tests (`PactWriterTests`). Every pact is checked by `contracts/test/pact-files.test.ts`: the **PactFlow V4 schema**, vendored byte for byte in `contracts/vendor` (SHA-256 checked) with **two documented, tested patches** (`contentTypeHint` optional, `transport` allowed on HTTP interactions, both as the V4 specification and Pact JVM have them); every provider state in the registry `contracts/provider-states.yaml`; and the same description meaning the same state across pacts. Each provider's verifier also requires a pact from every expected consumer and sets up every registered state.
- **Reproducible pacts.** Each platform's tests rewrite only their own pacts. Every CI job that runs consumer tests ends with `contracts/check-pacts-fresh.sh`, which fails the job if `contracts/pacts` differs from the commit (untracked files included). This replaces decision 10's "no CI job yet".
- **The `contracts` CI job.** Ubuntu, Node 24, checkout with `fetch-depth: 0` (compat needs the base commit). It runs `contracts:check`; compat against `origin/<base branch>` on pull requests, and on a push to main against `github.event.before` (the commit before the push), skipped only when that is the all-zeros SHA (the push that creates main, with no earlier commit to compare); the schema and pact file tests; and both providers' verification of all seven pacts. It has no path filter, so a change to only a pact or a schema runs it. On failure it uploads the verifier output. plan-check does not depend on it.

### Mutation table, 5B

Run twice on 2026-12-17 with `npm run contracts:mutations -- --only …` in batches of three rows; both runs gave the same table. The provider verification column lists the consumer relationships that failed. Consumer tests are tv-web, vote-service, Android and iOS; where no consumer is named, all of them passed and every pact stayed byte-identical.

| Mutation | drift | compat | consumer tests | pacts stale | pact checks | provider Pact verification | documented examples |
|---|---|---|---|---|---|---|---|
| (a) live-sim `poll_id` → `pollId` in poll_open | **fails** | **fails** | pass | no | pass | **fails**: live-sim (android, ios, tv-web, vote-service); vote-service (android, ios, tv-web) | **fails** |
| (b) vote-service `counts` → `votes` in tally | **fails** | **fails** | pass | no | pass | **fails**: vote-service (android, ios, tv-web) | **fails** |
| (c) live-sim new event type `goal_disallowed` | **fails** | **fails** | pass | no | pass | pass | pass |
| (d) live-sim `scorer` required in goal | **fails** | **fails** | pass | no | pass | pass | pass |
| (e) vote-service drops `final` from the last tally | pass | pass | pass | no | pass | pass | **fails** |
| (f) Android decoder reads `pollId` | pass | pass | **fails**: android | **yes**: `android-live-sim.json` | **fails** | pass | pass |
| (g) iOS decoder reads `pollId` | pass | pass | **fails**: ios | **yes**: `ios-live-sim.json` | **fails** | pass | pass |
| (h) live-sim removes `run` from `resumed` | **fails** | **fails** | pass | no | pass | **fails**: live-sim (android, ios, tv-web, vote-service) | **fails** |
| (i) vote-service drops `option_id` from the 409 `already_voted` body | **fails** | **fails** | pass | no | pass | **fails**: vote-service (android, ios, tv-web) | **fails** |
| (j) vote-service `poll_id` → `pollId` in poll_state, bumped to 2.0.0 with a changelog section and updated examples | **fails** | pass (major bump) | pass | no | pass | **fails**: vote-service (android, ios, tv-web) | pass |

Reading it:

- **(a) closes the 5A gap.** vote-service's break used to show only in an example check; it now fails provider verification of the vote-service → live-sim pact, and because vote-service no longer opens the poll, vote-service's own verification for android, ios and tv-web fails as well.
- **(j) is the point of keeping compat and Pact apart.** A correctly versioned breaking change passes compat, which checks the version, and still fails every consumer that reads the renamed field. A version bump records a break; it does not make it safe to deploy.
- **(f) and (g)** fail on the consumer side: the decoder test fails against the old interaction, and a decoder change that rewrites its pact leaves a stale pact, which the stale check fails in CI.
- **(c), (d) and (e) show what pacts do not catch, by design.** The consumers are loose: they ignore unknown event types, do not need `scorer` and do not read `final`. A new event type, a newly required field or an unread field is caught only by drift, compat and the documented examples.
- **Running the table.** The first full run, all rows in one process, was killed by the system for low memory during row (a): every row runs Jest, Gradle and a Swift build in Docker. The runner restores files in `finally` blocks, which do not run when the process is killed, so row (a)'s edits stayed in the tree; they were restored by hand with `git checkout` and checked against the runner's pact backup and `contracts:check`. **A restore of leftovers from a killed run is not built yet.** The runner refuses to start when `contracts:check` fails, which catches leftover provider schema edits but not leftover decoder, scenario or test edits. Until it is built: run in batches (`--only a,b,c`) and run `git status` after an interrupted run.

### Limits, 5B

- Pacts do not catch (c), (d) or (e), as above.
- No broker and no can-i-deploy: pacts are committed files verified against the working tree, with no deployed versions to compare (not-tested.md).
- Contracts cover the shape of messages and responses, not ordering, timing or behaviour (for example, that poll_close follows poll_open or when a tally is pushed); those remain with the scenario, end-to-end and chaos tests.
