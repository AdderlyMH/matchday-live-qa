# live-sim

**Phase 1A: done.** The simulated live match server. It plays a scripted match on a **virtual clock**, serves the match state over HTTP and WebSocket, and has a **test control API** so a test can recreate any live moment on demand: an ad break ending in the same tick a poll opens, a client joining mid-event, a duplicate or out-of-order message, a dropped connection, a kill switch flipped mid-show.

Owned by the live-sim team. Node 24 + TypeScript (strict), Fastify with `@fastify/websocket`, YAML scenarios validated with zod, tested with Jest. Stack choices: [ADR 0002](../docs/adr/0002-live-sim-stack.md).

## How it works

- A **scenario** (`scenarios/*.yaml`) is a timeline of events at virtual times relative to t+0, plus the state that already holds before t+0.
- The **engine** emits every timeline entry whose `at` has been reached, in listed order, each wrapped in an envelope `{ id: "evt-0001", seq: 1, at, type, payload }`. `seq` is strictly increasing with no gaps within one run, and `id` is derived from `seq`, so both are the same on every replay.
- State is a **pure reducer**: `state = reduce(state, event)`. The snapshot is the fold of the initial state and every event emitted so far, projected to the current virtual time (the match clock keeps running in play).
- Nothing in the event path reads the wall clock or uses randomness, so a replay always gives the same event log (a test replays each scenario 100 times and compares hashes).
- After a scenario is loaded, live-sim sits **just before t+0**: the snapshot is the initial state and nothing has been emitted. Events are emitted when the show is started or the clock is advanced; reading state never starts the show.

## Run it

From the repo root (PowerShell or any shell):

```powershell
npm ci
npm run build --workspace live-sim
```

**Manual mode** (the default, used by tests): time moves only when the control API advances it.

```powershell
$env:LIVE_SIM_CONTROL = '1'
$env:LIVE_SIM_SCENARIO = 'vote-003-poll-on-ad-break-end'
npm start --workspace live-sim
```

**Realtime mode** (demos): virtual time follows the wall clock times `LIVE_SIM_RATE`, and the show starts at once. The full match lasts 105 virtual minutes, so a rate of 30 plays it in 3.5 minutes.

```powershell
$env:LIVE_SIM_CLOCK = 'realtime'
$env:LIVE_SIM_RATE = '30'
npm start --workspace live-sim
```

Remove a variable with `Remove-Item Env:LIVE_SIM_CONTROL`. `npm run dev --workspace live-sim` builds and starts in one step.

## Environment variables

| variable                 | default              | meaning                                                                                                    |
| ------------------------ | -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `LIVE_SIM_PORT`          | `4000`               | HTTP and WebSocket port.                                                                                   |
| `LIVE_SIM_HOST`          | `127.0.0.1`          | Bind address. Set `0.0.0.0` only inside a container.                                                       |
| `LIVE_SIM_CONTROL`       | off                  | `1` mounts the test control API. Any other value (including `true`) leaves it off, and its routes are 404. |
| `LIVE_SIM_CLOCK`         | `manual`             | `manual` or `realtime`.                                                                                    |
| `LIVE_SIM_RATE`          | `1`                  | Realtime only: virtual ms per wall ms, > 0 and ≤ 1000.                                                     |
| `LIVE_SIM_SCENARIO`      | `full-match-demo`    | Scenario loaded at start, by file name with or without `.yaml`.                                            |
| `LIVE_SIM_SCENARIOS_DIR` | `live-sim/scenarios` | Folder scenarios are read from.                                                                            |

An empty variable counts as not set. An invalid value stops the server with a message naming the variable.

## Endpoints

| method | path                         | body                                       | what it does                                                                                                                                                                                                                                                                                   |
| ------ | ---------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/health`                    |                                            | `{ "status": "ok" }`                                                                                                                                                                                                                                                                           |
| GET    | `/time`                      |                                            | `{ virtual_ms, running, mode }`                                                                                                                                                                                                                                                                |
| GET    | `/snapshot`                  |                                            | The snapshot (see below).                                                                                                                                                                                                                                                                      |
| GET    | `/flags`                     |                                            | `{ "polls.enabled": true, … }`                                                                                                                                                                                                                                                                 |
| GET    | `/live?since=<seq>`          |                                            | WebSocket feed. See [WebSocket messages](#websocket-messages). A bad `since` (not a whole number ≥ 0) is an HTTP 400 on upgrade.                                                                                                                                                               |
| POST   | `/control/load`              | `{ "scenario": "full-match-demo" }`        | Loads a scenario and rewinds to just before t+0. 404 if the file does not exist, 422 with the bad fields if it is invalid.                                                                                                                                                                     |
| POST   | `/control/reset`             | none                                       | Rewinds the current scenario to just before t+0 and clears the log.                                                                                                                                                                                                                            |
| POST   | `/control/start`             | none                                       | Starts the show: emits what is due (the t+0 entries) and, in realtime mode, lets time run.                                                                                                                                                                                                     |
| POST   | `/control/pause`             | none                                       | Stops realtime time. Manual time never moves on its own.                                                                                                                                                                                                                                       |
| POST   | `/control/advance`           | `{ "ms": 30000, "arrival": "as_emitted" }` | Moves virtual time forward and emits every entry with `at` up to the new time, synchronously, before replying. `arrival: "reversed_within_tick"` delivers same-tick events to sockets in reverse order while seq stays as emitted (R-04). Works paused or running. Max 86 400 000 ms per call. |
| PUT    | `/control/flags/:name`       | `{ "enabled": false }`                     | Emits a `flag_change` at the current virtual time (R-06). 404 for a flag the scenario does not declare.                                                                                                                                                                                        |
| POST   | `/control/inject/duplicate`  | `{ "event_id": "evt-0002" }`               | Re-delivers an already emitted event, same id and seq, to every socket (R-04). State and log do not change.                                                                                                                                                                                    |
| POST   | `/control/inject/disconnect` | none                                       | Drops every `/live` socket without a close handshake, like a network failure (R-03). Clients see close code 1006.                                                                                                                                                                              |
| GET    | `/control/log`               |                                            | `{ events: [...] }`: the full event log of this run.                                                                                                                                                                                                                                           |

The `/control/*` routes exist only when `LIVE_SIM_CONTROL=1`. Every input is validated with zod; a bad input is `400 { "error": "invalid body", "details": [{ "path": "ms", "message": "…" }] }`. Every error response has the shape `{ error, details? }`.

Loading or resetting a scenario closes every `/live` socket with code **4001**: the old seq numbers mean nothing in the new run, so clients should reconnect **without** `since`. A client that reconnects with an old `since` anyway gets a reset snapshot if that seq is beyond the new run's `last_seq`. If it is not beyond, live-sim cannot tell (seq numbers carry no run id) and answers `resumed`. That is why the 4001 close tells clients to drop `since`.

### WebSocket messages

Every message on `/live` is a JSON object with a `type`:

| message                                                  | when                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ "type": "snapshot", "snapshot": {…} }`                | First message when the client connects **without** `since`.                                                                                                                                                                                              |
| `{ "type": "resumed", "from_seq": 7 }`                   | First message when `0 <= since <= last_seq` of the current run. No snapshot follows: the client keeps its own state. live-sim then replays every logged event with seq > `since`, in seq order, and continues live. Nothing at or below `since` is sent. |
| `{ "type": "snapshot", "reset": true, "snapshot": {…} }` | First message when `since` is greater than `last_seq`: the client comes from an older run (the scenario was loaded or reset). The client must drop its state and start from this snapshot. Nothing is replayed.                                          |
| `{ "type": "event", "event": {…} }`                      | Each replayed event, then each new event, as emitted. An injected duplicate (R-04) arrives as a second `event` message with the same id and seq.                                                                                                         |

The first message, the replay and the subscription to live events happen in one synchronous step on the server, so a resume has no gap and no duplicate even while events keep arriving (tested by reconnecting while the clock advances). Clients still dedupe by event id and seq, because `/control/inject/duplicate` and `arrival: "reversed_within_tick"` exist to check that they do.

### Snapshot

```json
{
  "virtual_ms": 12000,
  "last_seq": 2,
  "match": {
    "home": { "id": "lumen-bay", "name": "Lumen Bay Lanterns", "short_name": "LBL" },
    "away": { "id": "ironvale", "name": "Ironvale Foxes", "short_name": "IVF" },
    "score": { "home": 1, "away": 0 },
    "period": "half_time",
    "match_clock_ms": 2700000
  },
  "ad_break": { "active": false, "started_at_ms": null },
  "poll": {
    "id": "poll-1",
    "question": "Who will score next?",
    "options": [{ "id": "option-a", "label": "Lumen Bay Lanterns" }],
    "state": "open",
    "opened_at_ms": 0,
    "closes_at_ms": 30000
  },
  "flags": { "polls.enabled": true }
}
```

`period` is one of `pre_match`, `first_half`, `half_time`, `second_half`, `full_time`. `poll.state` is `none`, `open` or `closed`; `closes_at_ms` is the planned close while open and the actual close once closed. live-sim knows only the poll configuration: vote counts belong to vote-service.

## How a test recreates a moment

A test never sleeps: it loads a scenario, connects, and moves the virtual clock to the moment it needs. Example in PowerShell, recreating the VOTE-003 moment (the ad break ends and the poll opens in the same tick, delivered in reverse order):

```powershell
$base = 'http://127.0.0.1:4000'
$json = @{ ContentType = 'application/json' }

Invoke-RestMethod -Method Post "$base/control/load" @json -Body (@{ scenario = 'vote-003-poll-on-ad-break-end' } | ConvertTo-Json)
# A client connected now sees the ad break playing since t-30000ms.

$r = Invoke-RestMethod -Method Post "$base/control/advance" @json -Body (@{ ms = 0; arrival = 'reversed_within_tick' } | ConvertTo-Json)
$r.emitted | Select-Object seq, at, type      # 1 ad_break_end, 2 poll_open (sockets got 2 first)

Invoke-RestMethod -Method Put "$base/control/flags/polls.enabled" @json -Body (@{ enabled = $false } | ConvertTo-Json)
Invoke-RestMethod -Method Post "$base/control/inject/duplicate" @json -Body (@{ event_id = 'evt-0002' } | ConvertTo-Json)
Invoke-RestMethod "$base/snapshot"
```

## Scenario file format

| field         | required | meaning                                                                                                                                                        |
| ------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | yes      | Kebab-case name; by convention the file name without `.yaml`.                                                                                                  |
| `description` | yes      | What happens, in plain words.                                                                                                                                  |
| `teams`       | yes      | `home` and `away`, each `{ id, name, short_name }`. Invented teams only (CLAUDE.md rule 1).                                                                    |
| `polls`       | no       | Poll configuration: `{ id, question, options: [{ id, label }], duration_ms }`. 2–6 options.                                                                    |
| `flags`       | no       | Kill-switch flags and their initial values. Only declared flags can be changed.                                                                                |
| `initial`     | no       | State that holds **before t+0**: `ad_break: { active, started_at_ms }` (≤ 0) and `match: { period, score, match_clock_ms }`.                                   |
| `timeline`    | yes      | `{ at, type, payload }` entries. `at` is whole virtual ms from t+0, in time order. Same-`at` entries are emitted in listed order with consecutive seq numbers. |

Event types and payloads:

| type                                                                                      | payload                                            |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `match_start`, `half_time`, `match_resume`, `match_end`, `ad_break_start`, `ad_break_end` | none (may be left out)                             |
| `goal`                                                                                    | `{ team: home \| away, scorer?: string }`          |
| `poll_open`, `poll_close`                                                                 | `{ poll_id }`, a poll declared under `polls`       |
| `flag_change`                                                                             | `{ name, enabled }`, a flag declared under `flags` |

Annotated example (`scenarios/vote-003-poll-on-ad-break-end.yaml`):

```yaml
name: vote-003-poll-on-ad-break-end # plays test-plan scenario VOTE-003
description: >
  An ad break has been playing since t-30000ms. At t+0ms it ends and poll-1
  opens in the same tick. poll-1 closes at t+30000ms.

teams:
  home: { id: lumen-bay, name: Lumen Bay Lanterns, short_name: LBL }
  away: { id: ironvale, name: Ironvale Foxes, short_name: IVF }

polls:
  - id: poll-1
    question: Who will score next?
    options:
      - { id: option-a, label: Lumen Bay Lanterns }
      - { id: option-b, label: Ironvale Foxes }
      - { id: option-c, label: No more goals }
    duration_ms: 30000 # sets closes_at_ms in the snapshot

flags:
  polls.enabled: true # the kill switch clients must honour (R-06)

initial: # already true before t+0
  match: { period: half_time, score: { home: 1, away: 0 }, match_clock_ms: 2700000 }
  ad_break: { active: true, started_at_ms: -30000 }

timeline:
  - at: 0 # t+0ms, seq 1
    type: ad_break_end
  - at: 0 # same tick, seq 2: always after ad_break_end
    type: poll_open
    payload: { poll_id: poll-1 }
  - at: 30000
    type: poll_close
    payload: { poll_id: poll-1 }
```

An invalid file is rejected with its file name and the path to every bad field, for example:

```text
Invalid scenario broken.yaml:
  - timeline[1].payload.poll_id: unknown poll poll-9; declare it under polls
  - timeline[2].at: timeline must be in time order: 0 comes after 5 (timeline[1].at)
```

## Tests

```powershell
npm test --workspace live-sim               # all suites
npm run test:ci --workspace live-sim        # with coverage (threshold 85% lines and branches)
```

| suite              | what it covers                                                                                                                                                                                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/unit`        | Scenario parser (valid files, one case per kind of invalid file), clocks (manual, realtime with a fake wall clock), reducer (each event type, the pre-t+0 state, purity), flag store, engine, config.                                                                                                                  |
| `test/component`   | A real server on a random port with `ws` clients: same-tick order (R-01), mid-event join (R-02), `since` resume and reset snapshot, gap-free while events keep arriving (R-02, R-03, R-04), duplicates and reversed arrival (R-04), flag changes (R-06), disconnects (R-03), control API off is 404, bad input is 400. |
| `test/determinism` | Each scenario replayed 100 times with different step sizes; every event-log hash must be equal.                                                                                                                                                                                                                        |

Test names carry the **risk id** they cover (`R-01: …`), not the shared scenario ids: those are for client tests that plan-check counts. Reports: `reports/junit/live-sim/junit.xml` and `reports/coverage/live-sim/`.

Tests wait on conditions, never on time: the WebSocket test client resolves when the expected messages have arrived and fails at once if the socket closes first. ESLint rejects `setTimeout`, `setInterval`, `timers/promises` and sleep helpers in test files (CLAUDE.md rule 4), and `.skip`/`.only` (rule 7).
