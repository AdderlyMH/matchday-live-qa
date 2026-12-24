# vote-service

**Phase 1B: done.** Accepts and counts votes for live polls. It follows [live-sim](../live-sim/README.md)'s event feed to know when each poll opens and closes, takes one vote per member per poll, makes every retry safe with an `Idempotency-Key`, keeps votes across restarts (file store), and pushes live tallies to clients over WebSocket. A test control API lets tests wait on conditions and inject the classic lost-acknowledgement failure.

Owned by the vote-service team (a role: one person built every part). Same stack as live-sim (Node 24, strict TypeScript, Fastify 5, zod, Jest); design decisions in [ADR 0003](../docs/adr/0003-vote-service-design.md).

## How it follows live-sim

- vote-service connects to live-sim `GET /live` as a client and tracks `applied_seq`, the highest seq it has fully applied. Events are applied strictly in seq order, one at a time: an early event waits for the gap to fill, and an event at or below `applied_seq` (a duplicate) is dropped.
- `poll_open`: it reads the question and options from live-sim `GET /polls/:id`, then opens the poll. `poll_close`: it closes the poll. Other event types are ignored.
- It follows live-sim's **run id** (in live-sim's snapshot and `resumed`). After any disconnect it reconnects with `since=<applied_seq>&run=<run>`, waiting 250 ms, then 500 ms, 1 s … up to 5 s between attempts.
  - `resumed`: it keeps its state and applies only events with a higher seq.
  - A snapshot with `reset: true` (live-sim sends one whenever the run differs, whatever `since` is), or close code 4001: a new live-sim run. All polls and votes are dropped and it starts again.
  - The first connection of a run has no `since`: the snapshot gives the current poll's state.
- If live-sim cannot be reached while a `poll_open` is applied, the link drops the connection and applies the event again after the resume.
- A poll it has not seen (after a restart or a late start) is looked up with live-sim `GET /polls/:id`, which reports the poll's state in the current run. vote-service uses that state as far as it has applied it: a poll that closed before a restart is `closed` (409 `poll_closed`, stored counts kept), one that has not opened is `not_open` (409 `poll_not_open`). A poll from another live-sim run is 503 until vote-service resyncs.

## Voting rules

| case                                                      | answer                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Accepted                                                  | `201 { vote_id, poll_id, member_id, option_id, accepted_at_seq }`                                                                                |
| Same `Idempotency-Key`, same payload (a retry)            | `200`, the same body as the first response, header `Idempotent-Replay: true`. Nothing is counted again, even after the poll closed or a restart. |
| Same `Idempotency-Key`, different payload                 | `422 { error: "idempotency_key_reuse" }`                                                                                                         |
| Same member, another key, same poll                       | `409 { error: "already_voted", option_id: <their first vote> }`. The first vote wins; votes are never changed.                                   |
| Poll not opened yet (live-sim knows it)                   | `409 { error: "poll_not_open" }`                                                                                                                 |
| Poll closed                                               | `409 { error: "poll_closed" }`                                                                                                                   |
| Option the poll does not have                             | `422 { error: "unknown_option", details: { option_id, options } }`                                                                               |
| Poll live-sim does not know                               | `404 { error: "unknown_poll" }`                                                                                                                  |
| Missing or bad `Idempotency-Key` or body                  | `400 { error, details: [{ path, message }] }` (same shape as live-sim)                                                                           |
| live-sim unreachable for a poll vote-service has not seen | `503 { error: "live_sim_unavailable" }`                                                                                                          |

**When is a vote on time? (R-13)** A vote is accepted if the poll is open at the moment vote-service commits it, that is, vote-service has not yet applied that poll's `poll_close`. **The response is authoritative**: 201 means counted, 409 `poll_closed` means not counted, whatever the client's clock says. `accepted_at_seq` is the live-sim seq vote-service had applied when it committed the vote, so a disputed vote can be traced. Clients must show the server's answer, not guess from a countdown.

`Idempotency-Key`: 1–200 visible ASCII characters, unique per vote attempt (a UUID made once per tap is ideal), reused unchanged on every retry of that attempt. Keys are global, not per poll.

## Endpoints

| method | path                    | body                                                  | what it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------ | ----------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/health`               |                                                       | `{ status: "ok", live_sim: "connected" \| "connecting", applied_seq }`                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET    | `/polls/:id`            |                                                       | `{ id, state: "not_open" \| "open" \| "closed", question, options, counts: { option_id: n }, total, version, applied_seq }`. `version` = accepted votes (only goes up). 404 / 503 as above.                                                                                                                                                                                                                                                                                  |
| POST   | `/polls/:id/votes`      | `{ member_id, option_id }` + header `Idempotency-Key` | Casts a vote; see the rules above.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET    | `/live`                 |                                                       | WebSocket tally push; see the message table below.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| POST   | `/control/reset`        | none                                                  | Clears votes and polls (tally sockets closed with 4001) and resyncs from a fresh live-sim snapshot; clears a pending `fail-next`. live-sim's run does not change.                                                                                                                                                                                                                                                                                                            |
| GET    | `/control/votes`        |                                                       | `{ votes: [...] }`: every accepted vote, with its idempotency key and `accepted_at_seq`.                                                                                                                                                                                                                                                                                                                                                                                     |
| GET    | `/control/applied-seq`  |                                                       | `{ applied_seq, run, live_sim }`. `run` is the live-sim run vote-service follows (0 before its first sync).                                                                                                                                                                                                                                                                                                                                                                  |
| POST   | `/control/wait-for-seq` | `{ seq, timeout_ms?, min_run? }`                      | Returns `{ applied_seq, run }` once connected with `applied_seq >= seq` and the followed live-sim `run >= min_run`, or `504 { error: "timeout", applied_seq, run }`. `timeout_ms` 1–10000, default 5000.                                                                                                                                                                                                                                                                     |
| POST   | `/control/fail-next`    | `{ count, mode }`                                     | Fails the next `count` votes. `error_before_commit`: 503 `injected_failure`, nothing stored. `drop_response_after_commit`: the vote is committed, then the connection is destroyed with no response (lost acknowledgement, R-03). Replays do not consume it; `drop_response_after_commit` waits for a vote that actually commits. A failure not used up is cleared when vote-service follows a new live-sim run (load, reset or restart), so it never reaches the next test. |

The `/control/*` routes exist only when `VOTE_CONTROL=1`; otherwise they are 404. **They are for test stacks only and must never be exposed.**

## WebSocket messages (`GET /live`)

| message                                                                           | when                                                                                                 |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `{ type: "tally_snapshot", polls: [{ poll_id, state, counts, total, version }] }` | First message on connect: every poll vote-service knows in this run.                                 |
| `{ type: "poll_state", poll_id, state, version }`                                 | A poll opened or closed.                                                                             |
| `{ type: "tally", poll_id, counts, total, version }`                              | After accepted votes, **at most one per poll per event-loop turn** (a burst does not flood sockets). |
| `{ type: "tally", …, final: true }`                                               | The last tally, right after `poll_state` closed.                                                     |
| close code **4001**                                                               | A new run: poll ids and versions start again. Reconnect and start from the new `tally_snapshot`.     |

Clients drop any `tally` whose `version` is lower than the one they have. Every message has a zod schema in [`src/messages.ts`](src/messages.ts) (the phase 5 contracts start there).

## Environment variables

| variable        | default                 | meaning                                                          |
| --------------- | ----------------------- | ---------------------------------------------------------------- |
| `VOTE_PORT`     | `4100`                  | HTTP and WebSocket port.                                         |
| `VOTE_HOST`     | `127.0.0.1`             | Bind address. `0.0.0.0` only inside a container.                 |
| `LIVE_SIM_URL`  | `http://127.0.0.1:4000` | live-sim base URL (http or https).                               |
| `VOTE_CONTROL`  | off                     | `1` mounts the control API. Any other value leaves it off (404). |
| `VOTE_STORE`    | `memory`                | `memory` (lost on restart) or `file`.                            |
| `VOTE_DATA_DIR` | —                       | Required with `VOTE_STORE=file`: folder for `votes.jsonl`.       |

An empty variable counts as not set. An invalid value stops the service with a message naming the variable.

## File store

One JSON line per accepted vote in `<VOTE_DATA_DIR>/votes.jsonl`: `vote_id`, `idempotency_key`, `poll_id`, `member_id`, `option_id`, `accepted_at_seq`.

- **Write order:** a vote is written before it is counted, so a failed write counts nothing.
- **Start-up:** votes and idempotency keys are rebuilt from the file. A restart in the middle of a poll loses no accepted vote, counts none twice, and an old `Idempotency-Key` still replays.
- **Bad lines:** a torn last line (crash mid-write) is reported in the log and cut off. Any other bad line stops start-up with the line number.
- **New runs:** a new live-sim run empties the file.

## Run it

Without Docker (PowerShell, from the repo root; start live-sim first, see its README):

```powershell
npm ci
npm run build --workspace vote-service
$env:VOTE_CONTROL = '1'
$env:VOTE_STORE = 'file'; $env:VOTE_DATA_DIR = "$env:TEMP\matchday-votes"
npm start --workspace vote-service
```

### Run it with Docker

```powershell
npm run compose:up      # docker compose up --build --wait: live-sim :4000 and vote-service :4100 on 127.0.0.1
npm run test:smoke      # smoke suite against the running stack
npm run compose:logs
npm run compose:down    # docker compose down -v (also deletes the vote volume)
```

The compose stack runs both control APIs and a file store on a named volume, publishing ports on 127.0.0.1 only. Images: multi-stage on `node:24-bookworm-slim`, production dependencies only, user `node`, `HEALTHCHECK` with Node. vote-service is healthy only while connected to live-sim.

### PowerShell example: a vote, a lost acknowledgement, a safe retry

```powershell
$sim = 'http://127.0.0.1:4000'; $vote = 'http://127.0.0.1:4100'
$json = @{ ContentType = 'application/json' }

# live-sim's new run id comes back in the load response.
$run = (Invoke-RestMethod -Method Post "$sim/control/load" @json -Body (@{ scenario = 'vote-003-poll-on-ad-break-end' } | ConvertTo-Json)).snapshot.run
Invoke-RestMethod -Method Post "$vote/control/wait-for-seq" @json -Body (@{ seq = 0; min_run = $run } | ConvertTo-Json) | Out-Null
Invoke-RestMethod -Method Post "$sim/control/advance" @json -Body (@{ ms = 0 } | ConvertTo-Json) | Out-Null
Invoke-RestMethod -Method Post "$vote/control/wait-for-seq" @json -Body (@{ seq = 2; min_run = $run } | ConvertTo-Json)

# The next vote is committed but its response is lost.
Invoke-RestMethod -Method Post "$vote/control/fail-next" @json -Body (@{ count = 1; mode = 'drop_response_after_commit' } | ConvertTo-Json)
$body = @{ member_id = 'member-a'; option_id = 'option-b' } | ConvertTo-Json
$key = @{ 'Idempotency-Key' = 'tap-0001' }
try { Invoke-RestMethod -Method Post "$vote/polls/poll-1/votes" @json -Headers $key -Body $body } catch { "first try: $($_.Exception.Message)" }
Invoke-RestMethod -Method Post "$vote/polls/poll-1/votes" @json -Headers $key -Body $body   # replay: same vote_id
(Invoke-RestMethod "$vote/polls/poll-1").total                                            # 1
```

## Tests

```powershell
npm test --workspace vote-service         # unit, component and burst
npm run test:ci --workspace vote-service  # with coverage (threshold 85% lines and branches)
npm run test:smoke                        # against a running stack (LIVE_SIM_URL, VOTE_URL)
```

| suite            | what it covers                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/unit`      | Poll state machine, tally (ledger), idempotency store, file store (round trip, torn last line, corruption, restart), message schemas (also against a real live-sim's output), env parsing, the live-sim link with a fake scheduler and fake sockets (order, duplicates, gaps, resume, new run, backoff), tally hub coalescing, engine edge cases.                                                        |
| `test/component` | A real live-sim and a real vote-service in-process on random ports: polls follow live-sim (R-01), same-tick open in both arrival orders, every voting rule, resume after `inject/disconnect` with no gap or double count (R-03, R-04), new run resets (R-02), tally push with versions and `final`, `fail-next` in both modes with a safe retry (R-03), restart with the file store (R-03), control API. |
| `test/burst`     | 2,000 members with 100 requests in flight plus 200 same-key retries: total 2000, counts equal the vote log, the final tally equals `GET /polls/:id` (R-09). The same 500 votes in 5 seeded orders give the same counts.                                                                                                                                                                                  |
| `test/smoke`     | Against the compose stack: load the ad-break scenario, open the poll, vote, check the tally, close, late vote is 409.                                                                                                                                                                                                                                                                                    |

Reports: `reports/junit/vote-service/junit.xml` (smoke: `reports/junit/smoke/junit.xml`) and `reports/coverage/vote-service/`. Test names carry the risk ids they cover.

**Testing notes.**

- **Real HTTP only:** tests use real HTTP on random ports, not Fastify's `app.inject`. Under Jest's CommonJS runtime, `inject` loads `light-my-request`, which requires the ESM-only `cookie` package and fails.
- **No sleeps:** reconnects are stepped with a fake scheduler, and every wait is a condition (a message, `wait-for-seq`, a scheduled task).
