# ADR 0003: vote-service design

- **Status:** Accepted
- **Date:** 2026-12-13

## Context

vote-service (phase 1B) accepts and counts votes for live polls. It must agree with live-sim on when a poll is open, survive retries, reconnects and restarts without losing or double counting a vote (R-03), stay correct under a burst at poll open (R-09), and give one clear answer for a vote sent around the close (R-13). It also needs a control API so end-to-end tests can wait on conditions and inject failures, and it runs next to live-sim in Docker Compose for smoke tests.

## Decision

1. **Same stack as live-sim** ([ADR 0002](0002-live-sim-stack.md)): Node 24, strict TypeScript, Fastify 5 + `@fastify/websocket`, zod, Jest with `@swc/jest`, root ESLint and Prettier. `ws` is a runtime dependency (the live-sim client).

2. **live-sim is the source of truth for poll state.** vote-service follows `GET /live` as a client:
   - It tracks `applied_seq`, applies events strictly in seq order one at a time, holds back an event that arrives early and drops one at or below `applied_seq` (R-04).
   - On `poll_open` it reads the poll's question and options from live-sim's `GET /polls/:id` (added in this phase), then opens the poll. If live-sim is unreachable, the link drops the connection and the event is applied again after the resume, so `applied_seq` never passes an event that was not applied.
   - live-sim owns a **run id** (one per load or reset, increasing; in the snapshot and in `resumed`; wall-clock ms since phase 6A, see Consequences). vote-service stores the run it follows and reconnects after any disconnect with `since=<applied_seq>&run=<run>`, with backoff 250 ms doubling to 5 s. `resumed` keeps state. A snapshot with `reset: true` (live-sim sends one whenever the run differs, whatever `since` is) or close code 4001 means a new live-sim run: all polls and votes are dropped. The first connection of a run has no `since`, and the snapshot gives the current poll's state.
   - Reconnect timing goes through an injected `Scheduler`: real timers in production, a fake the test steps by hand, so no test sleeps.
   - A poll vote-service has not seen yet (after a restart, a late start, or a vote before `poll_open`) is looked up on demand with live-sim's `GET /polls/:id`, which reports the poll's state in the current run, derived from live-sim's event log, with the seq of its `poll_open` and `poll_close`. vote-service takes that state **only as far as it has applied**: a `poll_close` whose seq is above its `applied_seq` does not close the poll yet (R-13). A poll from another live-sim run is 503 until vote-service resyncs. Unknown to live-sim: 404.

3. **Voting rules.**
   - One poll per id; one vote per member per poll. The first vote wins and is never changed (409 `already_voted` with the first `option_id`).
   - `Idempotency-Key` is required. The same key with the same payload replays the first response (200, `Idempotent-Replay: true`) and counts nothing, even after the poll closed or the service restarted. The same key with another payload is 422 `idempotency_key_reuse`. Keys are global, not per poll.
   - **R-13 rule:** a vote is accepted if the poll is open at the moment vote-service commits it, that is, vote-service has not yet applied that poll's `poll_close`. The response is authoritative: a 201 is counted, a 409 `poll_closed` is not, whatever the client's clock or live-sim's emit time says. `accepted_at_seq` in the 201 records the live-sim seq that was applied at commit, so any disagreement can be traced.
   - From the last idempotency check to the commit, the code is synchronous. Node runs one request's synchronous code at a time, so two concurrent requests can never both pass the same check (R-09). The only `await` in the vote path is the on-demand poll lookup, and the idempotency check runs again after it.

4. **Store.**
   - The `memory` store is the default, and the one tests use.
   - The `file` store appends one JSON line per accepted vote to `<VOTE_DATA_DIR>/votes.jsonl` (vote id, idempotency key, member, poll, option, `accepted_at_seq`). At start-up it rebuilds votes and idempotency keys from the file. A vote is written before it is counted, so a failed write counts nothing.
   - **Torn writes:** a torn last line (the process died mid-write) is reported and cut off. A bad line anywhere else is corruption and stops start-up with the line number. Duplicate keys or members in the file are skipped and reported, never counted twice.
   - **Durability:** each write reaches the OS before the response is sent, so a process crash loses nothing. There is no fsync, so a power cut may.

5. **Tally push** on vote-service's own `GET /live`. On connect it sends `tally_snapshot`. After that it sends `poll_state` on open and close, `tally` after accepted votes, and a last `tally` with `final: true` on close.
   - Tallies are coalesced to at most one per poll per event-loop turn (`setImmediate`), so a burst does not flood sockets.
   - `version` is the number of accepted votes for the poll, so it only goes up within a run, and clients drop a lower version.
   - On a new run the hub closes its sockets with 4001 (as live-sim does), because poll ids and versions start again.
   - Every message, sent and received, is a zod schema in `vote-service/src/messages.ts`, ready to become a contract in phase 5. Received messages are parsed loosely (unknown fields and event types are ignored, R-08).

6. **Control API** (only with `VOTE_CONTROL=1`): `reset`, `votes`, `applied-seq`, `wait-for-seq` (returns when `applied_seq >= seq`, or 504 after at most 10 s) and `fail-next`.
   - `fail-next` has two modes: `error_before_commit` (503, nothing stored) and `drop_response_after_commit` (commit, then destroy the connection with no response). They recreate the two halves of R-03. A failure not used up belongs to its run: it is cleared when vote-service follows a new live-sim run (a `load`, a `reset`, a restart), so a test that failed before its vote cannot leave it armed for the next test (found in phase 7A, ADR 0015; fixed in 7B with a component test first).
   - `wait-for-seq` also takes `min_run`, live-sim's run id (returned by live-sim's `/control/load` and `/control/reset` in `snapshot.run`, and shown by `GET /control/applied-seq`). After live-sim loads a scenario, vote-service's old `applied_seq` could already be ≥ the target and satisfy the wait too early; waiting for the new run prevents that.

7. **Docker and Compose.**
   - **Images:** each part has a multi-stage image on `node:24-bookworm-slim`. It is built from the repo root with `npm ci --workspace <part>` against the root lockfile: dev dependencies in the build stage, production dependencies of that workspace only in the final stage. It runs as `node` with `NODE_ENV=production` and has a Node-based `HEALTHCHECK` (no curl). vote-service is healthy only while connected to live-sim.
   - **Compose:** a test stack with both control APIs on. Ports are published on 127.0.0.1 only, the file store sits on a named volume, and `depends_on: service_healthy` orders start-up.
   - **Smoke suite:** a separate Jest config drives the running stack using only HTTP and `wait-for-seq`.

## Consequences

- Positive:
  - Retries, reconnects, restarts and bursts are all covered by real mechanisms and tests (R-03, R-09, R-13).
  - End-to-end tests (phases 2–4) can drive both services by conditions alone.
  - The message schemas are ready to become contracts.
- Negative:
  - **Run ids across live-sim restarts: done (phase 6A, 2026-12-18, ADR 0014).** The run id was a counter per live-sim process, so after a restart and a reload of the show a vote-service (or any client) on old run 2 could resume into the new run 2. Chaos CH-007 found it; now each run is the wall clock in ms at the load, or one above the last run, so runs only go up and a restarted live-sim starts above every run of the process before. vote-service needed no change: it already starts over on the reset snapshot live-sim now sends (test/component/live-sim-restart.test.ts).
  - Stored votes do not record the live-sim run. If live-sim starts a new run while vote-service is down, the restarted vote-service syncs from a snapshot without `reset` and keeps the old run's votes. Storing the run with each vote would let it drop them.
  - One process, one store file: no horizontal scaling. That is fine for a simulator-driven test system.
- Follow-ups: store the live-sim run with each vote. (Making the run id unique across live-sim restarts is done, phase 6A.)

## Alternatives considered

- **vote-service owns the poll clock** (opens and closes polls by `duration_ms`). Rejected: two clocks would disagree around the close, which is exactly R-13; live-sim's events are the single truth.
- **SQLite or another database for the store.** More durable, but a native dependency on Windows and in slim images, and nothing in phase 1 needs queries. The JSON-lines log is enough to prove restart and idempotency behaviour.
- **Accept votes up to `closes_at_ms` from the poll configuration.** Rejected for the same reason: commit-time state is the only rule every platform can check against one server answer.
