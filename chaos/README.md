# chaos

**Phases 6A and 6B: done.** Fault injection with [Toxiproxy](https://github.com/Shopify/toxiproxy) (MIT): a real fault proxy between a protocol-level test client and the real live-sim and vote-service, in Docker Compose. Each experiment states a hypothesis, puts a fault on the wire, and checks the outcome against the services' own logs. They find what unit and end-to-end tests cannot make happen: answers lost after a commit, requests that arrive late, resets in the middle of a message, TCP data in tiny slices, slow links under a burst, a service restarted under its clients. Why Toxiproxy next to [net-switch](../tools/net-switch/README.md), and why a protocol-level client: [ADR 0014](../docs/adr/0014-chaos-toxiproxy.md).

**6B** adds the browser experiments (CH-1nn): the real tv-web, built and served by vite preview, in Chrome driven by Puppeteer, behind the same Toxiproxy, checked with the e2e suite's recorder invariants (I1 ad and poll never together, I2 focus never lost, I3 no duplicate feed item, I4 no page error), and the device clock skew (+5 min, −5 min, +1 h). They reuse tv-web's e2e harness through its entry point (`tv-web/e2e/harness/index.ts`); design and measured numbers in ADR 0014, "Phase 6B".

## Run it

Docker and Node 24, from the repo root, in PowerShell or any shell:

```powershell
npm ci
npm run chaos                        # stack up, every experiment once, reports, stack down
npm run chaos -- CH-003              # one experiment (or several: CH-001 CH-104)
npm run chaos -- CH-1                # every browser experiment (CH-0: every protocol one)
npm run chaos -- --repeat 5          # every experiment five times on one stack (flakiness check)
npm run chaos -- --help
```

To keep the stack between runs (faster while writing an experiment):

```powershell
npm run chaos:up                     # build and start live-sim, vote-service and Toxiproxy, wait until healthy
npm run chaos -- CH-005 --keep-stack # run against it, leave it up
npm run chaos:down                   # stop it and delete the vote volume
```

The chaos stack is its own Compose project (`matchday-chaos`): [docker-compose.yml](../docker-compose.yml) plus [docker-compose.chaos.yml](../docker-compose.chaos.yml). It never joins the default stack, but it publishes the same ports (4000, 4100), so stop the default stack first (`npm run compose:down`).

| what                  | address                                         | used by                                       |
| --------------------- | ----------------------------------------------- | --------------------------------------------- |
| live-sim proxy        | `127.0.0.1:6000` → `live-sim:4000`              | the clients in the experiments                |
| vote-service proxy    | `127.0.0.1:6100` → `vote-service:4100`          | the clients in the experiments                |
| Toxiproxy API         | `127.0.0.1:8474`                                | the experiments, `chaos:clear`                |
| live-sim, vote-service | `127.0.0.1:4000`, `127.0.0.1:4100`             | the experiments' own control-API calls only    |

Everything binds to 127.0.0.1. The proxies are created at start from [toxiproxy.json](toxiproxy.json). Toxiproxy is pinned (`ghcr.io/shopify/toxiproxy:2.13.0`) and started with a fixed seed, so random toxics repeat. Override any address with `CHAOS_TOXIPROXY_URL`, `CHAOS_LIVE_PROXY_URL`, `CHAOS_VOTE_PROXY_URL`, `LIVE_SIM_URL`, `VOTE_URL`.

Exit codes of `npm run chaos`: 0 every experiment passed every iteration; 1 an experiment failed (or left a toxic behind); 2 bad arguments; 3 the stack or the proxies were not ready (environment or infra, not a result).

## Read a result

Everything goes to `chaos/reports/` (gitignored), emptied at the start of each run:

| file                                   | what                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `summary.md`                           | One row per experiment: id, risk, hypothesis, `PASS n/n`, `FAIL 0/n` or `FLAKY k/n`, and its key numbers. Failures listed below, to be labelled. Also printed at the end, and in CI added to the job summary. |
| `summary.json`                         | The same, with every iteration's tests and numbers.                                                     |
| `junit-<n>.xml`, `junit-browser-<n>.xml`, `jest-protocol-<n>.json`, `jest-browser-<n>.json` | Iteration n of each batch, as JUnit and as Jest's JSON. |
| `memory.json`                          | Peaks while each batch ran: the chaos stack's containers, every Chrome process (also a desktop Chrome, if open), the whole machine. Also in `summary.md`. |
| `browser/<test title>/`                | Only when a browser experiment failed: `screenshot.png`, `page.html`, `recorder.json` (violations, the overlay and focus timeline with frame numbers, announcements, vote statuses), `console.log`, `control-calls.json`, `compose.log`. |
| `results/CH-nnn.<n>.json`              | An experiment's hypothesis, fault and every number it measured in iteration n (written as it goes, so a failed run keeps them). |
| `compose-logs-*.txt`, `proxies-*.json`, `compose-ps-*.txt` | Only when something failed: every container's log, the proxies and their toxics at that moment, the container states. |

A failed experiment is a hypothesis that did not hold. Before acting on it, label it (CLAUDE.md rule 6):

- **product**: the services did something the documented rules forbid (a vote counted twice, a gap after a resume, a resume into another run). The experiment's numbers and the compose logs are the evidence. Write the repro, report it; never loosen the check.
- **test**: the experiment or the protocol client is wrong (it read an answer wrongly, picked offsets that do not cut a frame). Fix the test, show the failing run.
- **environment**: the machine or Docker was the limit (an overloaded runner, a port taken). Compare the try errors and the compose logs with a healthy run.
- **infra**: CI or the registry failed (image pull, runner lost). The runner's exit code 3 means the stack never came up.

A flaky experiment (`FLAKY k/n`) is a finding too: run it with `--repeat` and read the iterations in `summary.json` side by side.

## Leftover toxics

Every toxic is added through a scope that removes it in `finally`, and the scope checks the proxy is clean afterwards. A run killed in the middle (Ctrl+C, a crash) can still leave one. The runner and every experiment check first and refuse to start, naming the toxic:

```text
Toxiproxy at http://127.0.0.1:8474 is not clean, so the experiments will not start:
  - toxic left on vote-service: ch003-latency-downstream (latency downstream latency=200 jitter=0)
Clear them with `npm run chaos:clear` …
```

Clear them with `npm run chaos:clear` (Toxiproxy `POST /reset`: removes every toxic, re-enables every proxy), or by hand with `Invoke-RestMethod -Method Post http://127.0.0.1:8474/reset`, or start again with `npm run chaos:down` and `npm run chaos:up`.

## Experiments

One file each in [experiments/](experiments/), with a header comment: id, risk, hypothesis, fault, expected, and what a failure would mean. Measured on a Windows 11 dev machine (Docker Desktop), eight runs of each (the first while writing it, a five-iteration run, two full runs); details and CI numbers in [ADR 0014](../docs/adr/0014-chaos-toxiproxy.md#measured).

| id     | risk       | hypothesis                                                                                                                                                                                    | fault                                                                                                     | result (local)                                                  |
| ------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| CH-001 | R-03       | A vote whose answer is lost after commit is retried with the same key, gets the 200 replay, and is counted once; tally = vote log.                                                            | `reset_peer` downstream on the vote proxy, removed before the retry; 10 members                           | PASS 8/8: answer lost after commit 10/10, retry = 200 replay 10/10, log = total = 10                                                    |
| CH-002 | R-03       | A vote reset before it reaches the server, then delivered late after the client gave up on that try, is counted once and the next retry gets the replay.                                      | `reset_peer` upstream (try 1); `latency` 1500 ms upstream with a 500 ms client timeout (try 2); 5 members | PASS 8/8: nothing stored after the reset; late vote landed 1.51–1.57 s after send; try 3 replay                                                    |
| CH-003 | R-09       | 1,000 votes at poll open over 200 ms latency and 16 KB/s each way are each counted once; final pushed tally = `GET /polls/poll-1` = vote log; attempt time within the measured bound.       | `latency` 200 ms + `bandwidth` 16 KB/s, both directions, every vote-proxy connection                      | PASS 8/8: 1000/1000 on the first try, 0 timeouts; p50 1.2–1.7 s, p95 1.5–2.1 s, max ≤ 2.2 s (bound p95 4 s, max 5 s)                                                    |
| CH-004 | R-02, R-04 | After each connection reset the client resumes with since+run: no gap, no duplicate, nothing replayed; its event list equals live-sim's log.                                                  | `reset_peer` downstream on the live proxy, 5 times, while the clock advances and events are emitted       | PASS 8/8: 5 resumes from the exact seq, 33 events, 0 duplicates, 0 violations                                                    |
| CH-005 | R-04       | Under 4-28 byte TCP slices and connections cut mid-message, no corrupted or half-received event is accepted; exactly the whole frames before the cut arrive; the client recovers to the log. | `slicer` 16±12 bytes throughout; `limit_data` at 37, 150, 263, 401, 555 bytes                             | PASS 8/8: cuts at 37/150/263/401/555 B delivered exactly 0/1/1/2/3 whole frames; 0 invalid                                                    |
| CH-006 | R-03, R-02 | Votes accepted before a vote-service restart are kept; a retry of an attempt from before the restart is a replay; the tally push resumes with a version not lower than before.               | `docker compose restart vote-service` during an open poll (file store), one answer lost before it         | PASS 8/8: 31 votes kept, replay after restart, version 31 → 31 → 32; healthy in 1.4–2.0 s                                                    |
| CH-007 | R-02       | A client that resumes with its old run after a live-sim restart gets a reset snapshot, never `resumed`.                                                                                       | `docker compose restart live-sim`; case 1 reconnect at once, case 2 after the show was loaded again       | Both cases get the reset snapshot since the run-id fix. Before it, case 2 got `resumed` 8/8: a product finding, fixed with tests on every platform ([ADR 0014](../docs/adr/0014-chaos-toxiproxy.md#finding-a-live-sim-restart-let-a-client-resume-into-another-play-through-ch-007-product-fixed))                                                    |


### Browser experiments (6B)

The real tv-web in Chrome, one member at a time. Every one ends by checking the page's recorder for I1-I4 violations. Measured seven times each (a five-iteration run and two full runs), 2026-12-18; all passed 7 of 7.

| id     | risk       | hypothesis | fault | result (local) |
| ------ | ---------- | ---------- | ----- | -------------- |
| CH-100 | R-05 (pre) | The skew patch runs before tv-web and every wall-clock source in its page reads the offset; tv-web reaches the services only through Toxiproxy. | device clock +5 min, −5 min, +1 h; latency 600 ms on each proxy | PASS 7/7: offset exact (± 2 ms); requests 8–15 ms, 609–615 ms with the toxic |
| CH-101 | R-05       | With the device clock +5 min, −5 min, +1 h off, tv-web shows what an unskewed device shows at the same server time: countdown, match clock, poll open and close, feed, a vote before the close. | device clock patched before the app loads | PASS 7/7: 0 of 30 screens differ in every run |
| CH-102 | R-02, R-04 | A member joining mid-match over a slow, sliced network reaches SYNC-001's screen with nothing replayed. | latency 800 ms + slicer on the live proxy | PASS 7/7: on screen in 2.2–2.3 s; no event ≤ seq 4 received |
| CH-103 | R-01       | Cut between the two same-tick messages of VOTE-003 (both orders) and resumed: the poll appears once, never during the ad break, focus moves once. | `limit_data` = the first message's frame (94 / 109 bytes) | PASS 7/7: resume since=1 [a] / since=0 [b]; 1 appearance, 1 focus move |
| CH-104 | R-03       | A UI vote whose answer is lost ends on Voted, counted once, with one Idempotency-Key. | `reset_peer` on the vote proxy during the vote | PASS 7/7: 502 then 200 replay, same key, 1 vote |
| CH-105 | R-06       | The kill switch flipped while cut off hides the poll at once on reconnect and blocks voting; flipped back on, the open poll returns and a vote counts. | Toxiproxy "down" on the live proxy | PASS 7/7: hidden 247–262 ms after reconnect, 0 vote requests; poll back, 1 vote |
| CH-106 | R-05, R-03 | CH-104 with the device clock +5 min: the same outcome. | clock +5 min and CH-104's fault | PASS 7/7: identical to CH-104 |

**Reading a browser experiment.** The screen is read at a server time: after the page has the events up to it and a `GET /time` answer at it, two frames later (`src/browser/page.ts`). A failure writes the artifacts above; start with `recorder.json` (which invariant broke, at which frame), then the screenshot and `control-calls.json` (what the scene was). Label it as in "Read a result". Device skew is run on tv-web only; for android and ios see docs/not-tested.md.

## The test clients

In [src/protocol/](src/protocol/). They are **protocol-level test clients, not the product clients**: they follow the documented protocols to the letter and record everything, so an experiment checks the protocol, not a client's healing of it.

- `LiveProtocolClient` (live-sim `/live`): resume with `since`+`run`, reset on a reset snapshot or close 4001, dedupe by id and seq. A gap or an unexpected first message is a recorded violation and is never healed; every message is parsed with live-sim's own strict schema, so anything cut, merged or corrupted is recorded as invalid and never applied. Every message is kept with its arrival order, connection, time and size.
- `VoteProtocolClient` (vote-service votes): one `Idempotency-Key` per attempt, the same key on every retry (network error, timeout, 5xx), 201 / 200 replay / 409 `already_voted` / 409 `poll_closed` read by the product rules and vote-service's schemas; every try recorded.
- `TallyProtocolClient` (vote-service `/live`): tallies by version (a lower one is dropped and counted), reconnects on its own.

[src/toxiproxy/](src/toxiproxy/) holds the typed Toxiproxy API client (fetch, no dependency) and the guard (`assertCleanProxies`, `ToxicScope`, `withToxics`). [src/harness/](src/harness/) holds the control-API calls, the scenes (open a poll, emit flag changes), bounded condition waits and the result files. [src/runner/](src/runner/) is `npm run chaos`. [src/browser/](src/browser/) is 6B: the browser stack (vite preview behind Toxiproxy and Chrome, started by the browser batch's global setup), `browserTest` (sessions through tv-web's e2e harness, recorder check, artifacts), the clock skew patch, the screen reading and the lost-vote scene.

## Rules for experiments

- Set the scene with the control APIs (load a scenario, advance the manual clock, emit flag changes); never wait on the wall clock. Waits are conditions: a client's `waitFor`, vote-service's `wait-for-seq`, or `pollUntil` for a service coming back after a restart, each with a bound that only stops a hang (CLAUDE.md rule 4, enforced by ESLint in `experiments/` and `test/`).
- Add toxics only through `withToxics` / `ToxicScope`. Control calls go straight to the services (`:4000`, `:4100`), never through a proxy.
- Check the outcome against the server's own record (`/control/log`, `/control/votes`, `GET /polls/:id`), not only the client's view.
- A bound (CH-003) comes from measured runs, with the numbers in ADR 0014; it is never widened to get green.
- A hypothesis that turns out false is a finding: keep the check, label the failure, report it.

## Tests

`npm test --workspace @matchday/chaos` runs the unit tests of the Toxiproxy client and guard (against a fake Toxiproxy), the three protocol clients (against fake WebSocket and HTTP servers: resume, reset, duplicates, gaps, invalid messages, retries with one key, timeouts, replays), the runner's arguments, summary and memory parsing, the stats and the waits, and the clock skew patch on a stand-in page scope (CH-100 proves it in real Chrome). `test:ci` adds coverage (threshold 85 % lines and branches; JUnit in `reports/junit/chaos/`). The experiments need the stack and run only through `npm run chaos`; the browser ones also need Chrome for Puppeteer (`npx puppeteer browsers install chrome`, once).

## CI

[.github/workflows/chaos.yml](../.github/workflows/chaos.yml): nightly at 03:37 UTC, by hand (`workflow_dispatch` with experiment ids and a repeat count), and on a pull request that changes `chaos/**`, `docker-compose.chaos.yml`, `tv-web/e2e/harness/**`, `test-plan/parity/src/**` or the workflow. Not part of `ci.yml`, not a required check. It installs Chrome (not cached) and checks it starts, fetches the previous chaos run's `summary.json` with the workflow token (or says in the summary why it could not), runs both batches, uploads `chaos/reports/` with the compose logs and the proxy state after every run, and writes the summary to the job summary: pass or fail per experiment, its hypothesis and key numbers, the previous run's result and the memory peaks.
