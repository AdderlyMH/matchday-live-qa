# ADR 0014: chaos with Toxiproxy

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Phase 6A covers the network half of the live risks: R-03 (a vote lost or counted twice across a reconnect), R-09 (a burst at poll open), R-02 and R-04 (a member who comes back gets a wrong state, duplicates, out-of-order events). The unit, component and end-to-end tests already prove the rules, but every fault they use is one the services make themselves or a clean on/off cut:

- vote-service's `fail-next` loses an answer from inside the process;
- live-sim's `inject/disconnect` closes its own sockets;
- tools/net-switch (ADR 0006) destroys every connection at once and refuses new ones until it is switched back.

None of them can make the faults that real networks make between two healthy processes: an answer lost after the commit because the connection was reset, a request that reaches the server after the client gave up on it, a message delivered in tiny TCP pieces, a connection cut part-way through a message, a slow link under 1,000 concurrent votes, a service restarted while its clients hold connections. Those are where idempotency, resume and framing code usually break.

## Decision

1. **Toxiproxy, next to net-switch, not instead of it.** [Toxiproxy](https://github.com/Shopify/toxiproxy) (Shopify, MIT, free) is a TCP proxy with an HTTP API that adds "toxics" to live connections: latency with jitter, bandwidth, slow close, timeout (drop all data), reset_peer (TCP RST on the next data), limit_data (close after N bytes, cutting the chunk that crosses N), slicer (cut data into small pieces). net-switch stays the end-to-end suites' **deterministic on/off switch**: tv-web, Android and iOS tests need a cut that happens at once, on command, the same way every time, and they get it. Toxiproxy gives **timing and byte-level faults** for experiments that ask what a fault does to the protocols and the stored state. Two tools with two jobs; neither suite needs the other's.

2. **A separate Compose project.** `docker-compose.chaos.yml` adds Toxiproxy to the default stack's file as its own project (`matchday-chaos`), never to the default stack. Image `ghcr.io/shopify/toxiproxy:2.13.0` (the latest release, 2026-10-14), pinned, started with a fixed seed (`-seed=6001`) so random toxics repeat. API on `127.0.0.1:8474`; one proxy per service, `127.0.0.1:6000 → live-sim:4000` and `127.0.0.1:6100 → vote-service:4100`, created at start from `chaos/toxiproxy.json`; healthcheck with the image's own `toxiproxy-cli` (the image has no shell). Everything on 127.0.0.1, with the TEST STACK ONLY header: Toxiproxy's API is unauthenticated and can proxy to any address. Clients reach the services only through the proxies; the experiments' own control-API calls go straight to `:4000` and `:4100`, so a toxic never cuts the experiment's control, the same rule as net-switch. vote-service's own link to live-sim is not proxied (see "Not covered").

3. **Our own Toxiproxy client.** The official clients are Go and Ruby; the Node client the Toxiproxy README lists is a community package. The API is a dozen JSON endpoints, so `chaos/src/toxiproxy/client.ts` is ~200 lines on `fetch`, with the toxics as a typed union (each type with its attributes), a `ToxiproxyError` with the status and body, and unit tests against a fake server. No new dependency.

4. **The guard.** A toxic left on a proxy changes every later result without a trace. So: every toxic is added through `ToxicScope` / `withToxics`, which removes it in `finally` (a toxic already gone is fine, any other error fails) and then checks the proxy has none left; the runner and every experiment check first that both proxies exist, point at the right service, are enabled and carry no toxic, and refuse to start otherwise, naming the toxic and how to clear it (`npm run chaos:clear`, Toxiproxy's `POST /reset`). The runner checks again after every iteration; a leftover fails the run.

5. **Protocol-level test clients, not the product clients.** The experiments use three small clients in `chaos/src/protocol/`, named `LiveProtocolClient`, `VoteProtocolClient` and `TallyProtocolClient` and marked in their headers as test clients. We did not reuse tv-web's `LiveClient` and vote flow, although they would run in Node (they take a socket factory and a scheduler), because they are built to **heal**: the live client batches per animation frame, swallows unparseable messages, and on a gap waits two seconds and reconnects with `since` to fill it, so the replay hides the gap. An experiment that asks "did the resume leave a gap?" must see the gap. Running them would also need a frame scheduler and a socket adapter that do not exist in the app, which is the "bending" the phase rules out. The test clients follow the documented protocols to the letter and record everything instead:
   - every message, with its arrival order, connection, time and size;
   - every message parsed with the **provider's own strict zod schema** (live-sim's `LiveMessageSchema`, vote-service's `VoteServiceMessageSchema` and answer schemas, mapped from source as vote-service's tests do), so anything cut, merged or corrupted is recorded as invalid and never applied;
   - a gap, an event before the first message, a `resumed` for another run or seq, or a snapshot of the wrong kind is a recorded **violation**, never healed;
   - the vote client makes one `Idempotency-Key` per attempt, reuses it on every retry (network error, timeout, 5xx), and reads 201, the 200 replay, 409 `already_voted` and 409 `poll_closed` by the product rules; every try is in the result.

   What that means: a passing experiment shows that **the protocols and the services** hold under the fault: what live-sim and vote-service send, store and count. It does not show that tv-web, Android or iOS render the right thing under the same fault; their healing logic is tested by their unit and end-to-end suites, and running them behind Toxiproxy is phase 6B.

6. **Experiments as Jest files, one per id.** `chaos/experiments/CH-nnn-*.test.ts`, each with a header comment (id, risk, hypothesis, fault, expected, what a failure means), test titles starting with the id, run serially (one stack, one Toxiproxy). Scenes are set with the control APIs only: scenario loads, manual clock advances, flag changes to make traffic. Waits are conditions: a client's `waitFor` (resolved on every change), vote-service's `wait-for-seq`, and `pollUntil` for a service coming back after a restart, each with a bound that only stops a hang; the ESLint sleep ban applies to `experiments/` and `test/`. Outcomes are checked against the server's own record (`/control/log`, `/control/votes`, `GET /polls/:id`), not only the client's view. Each experiment writes its numbers to `chaos/reports/results/` as it goes.

7. **The runner.** `npm run chaos` builds and starts the stack, runs the guard, runs Jest once per iteration (`--repeat N`) with JUnit and JSON output, dumps the compose logs, the proxy state and `docker compose ps` into `chaos/reports/` whenever something failed, writes `summary.md` (id, risk, hypothesis, `PASS n/n` / `FAIL` / `FLAKY k/n`, key numbers) and `summary.json`, appends the summary to the GitHub job summary, and always tears the stack down. `npm run chaos -- CH-003` runs one experiment; `--keep-stack` uses a stack started with `npm run chaos:up`. Exit 3 marks a stack that never came up (environment or infra), apart from a failed hypothesis (exit 1).

8. **A false hypothesis is a finding.** The experiment keeps its check, fails, and the failure is labelled and reported. It is not weakened, skipped or retried away. Bounds (CH-003) are set from measured runs, with the numbers below, and never widened to get green.

9. **CI: its own workflow.** `.github/workflows/chaos.yml`, separate from `ci.yml` and not a required check: nightly at 03:37 UTC (an odd minute, away from :00 and :30, where GitHub's scheduled runs queue and are delayed or dropped most), `workflow_dispatch` with experiment ids and a repeat count, and a `pull_request` trigger filtered to `chaos/**`, `docker-compose.chaos.yml` and the workflow itself, so the pull request that changes the suite proves it on GitHub. Ubuntu runner, `actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-artifact@v7` (current majors, same tag style as `ci.yml`). The stack is started by the workflow (`chaos:up`), so the compose logs and the proxy state are dumped and uploaded with the reports after every run, passed or failed.

## The experiments

| id | risk | fault | hypothesis |
|---|---|---|---|
| CH-001 | R-03 | `reset_peer` on the vote proxy's downstream stream: the request reaches vote-service, the first byte of the answer resets the connection; removed before the retry. 10 members. | One vote per attempt; the retry gets the 200 replay of the stored vote; tally = vote log. The vote is already in the log when the client sees the error (lost after commit). |
| CH-002 | R-03 | Try 1: `reset_peer` upstream (the request never reaches vote-service). Try 2: `latency` 1500 ms upstream, client timeout 500 ms (the client gives up; the request still arrives about a second later). Try 3: no fault. 5 members. | Still exactly one vote; nothing stored after try 1; the late request is the vote; try 3 is its replay. |
| CH-003 | R-09 | `latency` 200 ms and `bandwidth` 16 KB/s, both directions, on every vote-proxy connection, including the tally push. 1,000 members vote at once at poll open, each on its own connection. | All accepted, each once; vote log = accepted = `GET /polls/poll-1` total; final pushed tally = GET = counts from the log; attempt time p95 and max under the bound. |
| CH-004 | R-02, R-04 | `reset_peer` downstream on the live proxy, 5 rounds: the next event resets the connection, the clock advances and flags change while every reconnect attempt is reset too, then the toxic is removed and the client's own backoff brings it back. | Each round ends in `resumed` with `since` = the last seq it had; 0 duplicates, 0 resets, 0 violations; the client's events deep-equal live-sim's log. |
| CH-005 | R-04 | `slicer` (16±12 bytes, 50 µs apart) downstream for the whole experiment; then `limit_data` at 37, 150, 263, 401 and 555 bytes, each cutting the connection inside a frame. | Nothing invalid ever arrives; for each cut, exactly the whole frames before the cut byte arrive (computed from frame sizes) and nothing of the cut one; 5 resumes; the events equal the log. |
| CH-006 | R-03, R-02 | `docker compose restart vote-service` during an open poll with the file store; before it, 30 votes and one more whose answer is lost (`reset_peer`). | Same votes (same ids) after the restart; the lost attempt's retry with its key is a replay; the member's new attempt is 409 `already_voted`; the tally push reconnects with version ≥ before and goes on. |
| CH-007 | R-02 | `docker compose restart live-sim` with a client connected through the proxy. Case 1: the client resumes as soon as live-sim is back. Case 2: live-sim is restarted, the show is loaded again and plays on, then the client resumes. | The first message is a reset snapshot of the new run, never `resumed`. |

## Measured

On the Windows 11 dev machine (Docker Desktop, WSL 2), 2026-12-17/18: one first run of each experiment while writing it, a five-iteration run (`npm run chaos -- --repeat 5`), then two full runs (`npm run chaos`). Eight tests, about 30 s of experiments per iteration (the stack build and start come on top). Not measured on GitHub's runner when this was written. *(Phase 10: 17 runs up to 2026-12-24, 16 of them green. CH-003's p95 per attempt was 884 to 1,542 ms there. The red run, 50234558508, stopped without a summary.)*

| id | runs | passed | numbers |
|---|---|---|---|
| CH-001 | 8 | 8 | Every first try `network:UND_ERR_SOCKET`, the vote already stored (10/10); every retry a 200 replay with the stored vote; vote log 10 = total 10. |
| CH-002 | 8 | 8 | Try 1 network error, nothing stored; try 2 timed out at 500 ms; the late vote reached the log 1505–1568 ms after try 2 was sent; try 3 a 200 replay; 5 votes. |
| CH-003 | 8 | 8 | 1,000 of 1,000 accepted on the first try, 0 retries, 0 timeouts, 0 stale tallies; vote log = total = pushed final = 1,000. Attempt time over the 8 runs: p50 1218–1728 ms, p95 1480–2092 ms, max 1531–2183 ms; all 1,000 sent within 1.7–2.4 s; 353–704 tally messages for 1,000 votes (coalescing). |
| CH-004 | 8 | 8 | 5 resets, 5 resumes from exactly the last seq, 33 events, 11 connections (one reset reconnect attempt per round), 0 duplicates, 0 violations, events equal the log. |
| CH-005 | 8 | 8 | 71 events, all sliced; frames 139–140 bytes; cuts at 37, 150, 263, 401, 555 bytes delivered exactly 0, 1, 1, 2, 3 whole frames, every cut inside a frame; 0 invalid, 5 resumes, events equal the log. |
| CH-006 | 8 | 8 | 31 votes before and after the restart, same ids; restart to healthy 1.4–2.0 s; tally version 31 → 31 after reconnect → 32; the old attempt's retry a 200 replay; the member's new attempt 409 `already_voted`. |
| CH-007 | 8 | case 1: 8, case 2: 0 | Before the fix. Case 1: reset snapshot every time (old run 2–16, new run 1), restart 1.3–1.8 s, close 1005. Case 2: `resumed` every time (old run 2, new run 2): the finding below. After the fix: see "The fix". |

**The CH-003 bound:** p95 ≤ 4,000 ms and max ≤ 5,000 ms per attempt, about twice the worst run measured (p95 2092 ms, max 2183 ms), to absorb a slower runner. Correctness checks come first in the experiment, so a slow run still reports whether every vote was counted once. If CI's numbers differ much, re-measure there and record them here before moving the bound.

Observations, not failures: a toxic acts on every connection of its proxy, so the `reset_peer` that loses CH-006's answer also resets the tally push socket (it reconnects at once, which the experiment allows for). live-sim and vote-service close WebSockets with 1005 (no status) on SIGTERM, not 1001: clients treat it as any drop and resume, which is correct.

## Finding: a live-sim restart let a client resume into another play-through (CH-007, product, fixed)

**Label: product (live-sim).** Found on the first run, 2026-12-17, and failed the same way in every run (8 of 8) until the fix below, 2026-12-18.

- **Repro:** `npm run chaos -- CH-007`, the second test (`…after live-sim restarted and the show was loaded again…`). A fresh live-sim process is at run 1; loading the show makes run 2; a client follows it to seq 5 (match_start and four flag changes). live-sim restarts (run 1 again), the show is loaded again (run 2 again) and plays on to seq 11. The client reconnects with `since=5&run=2`.
- **Expected** (live-sim README, R-02): a snapshot with `reset: true`, because the client comes from another play-through.
- **Actual:** `{"type":"resumed","from_seq":5,"run":2}` and seq 6 to 11 of the new play-through. The client keeps events 1 to 5 of the old one, never sees the new run's goal at seq 2, half time or the ad break, and applies `poll_open`, `poll_close` and the second goal on top of the old state, so its score misses the first goal. Its list is `1:match_start 2-5:flag_change 6:poll_open …`; live-sim's log is `1:match_start 2:goal 3:half_time 4:ad_break_start 5:ad_break_end 6:poll_open …`. Nothing in the protocol lets any client notice.
- **Cause:** the run id is a counter per process (`MatchEngine.currentRun`, 1 at start, +1 per load or reset), and `LiveHub.join` resumes whenever `run` matches and `since <= last_seq`. ADR 0003 lists this under Consequences ("a restarted live-sim starts again at run 1 … a process-unique run would close this") as a follow-up; CH-007 shows it happens in the most ordinary restart: start, load the show, restart, load the show.
- **Case 1 passes:** a client that comes back before the run counter catches up (its old run, 2 or more, against the new run 1) gets the reset snapshot.
- **Same exposure elsewhere (not tested here):** vote-service follows live-sim with the same `since`+`run` resume, so it can resume into the new play-through too; the product clients (tv-web, android, ios) as well.
### The fix (2026-12-18)

Tests first: a live-sim component test with two live-sim instances on one port (the process before and after the restart, each with its own run clock) and the same load sequence, plus engine unit tests, failed with run 2 = run 2; a vote-service component test restarting live-sim under it failed the same way. Then:

- **The scheme: wall-clock ms with a floor.** Each load or reset sets `run = max(last run + 1, Date.now())` (`MatchEngine`, through an injected `runClock`; `createLiveSim` and the engine default to `Date.now`). Within a process runs still go up on every load (by one when loads come faster than one per ms, else to the clock), so vote-service's `wait-for-seq` with `min_run` (`run >= min_run`) keeps working; a new process starts at its own start time, above every run of the one before unless that one made more than one load per ms on average, or the wall clock was set back by more than the restart took. Clients compare runs only for equality (tv-web, android, ios refuse a `resumed` for another run) and send them back unchanged.
- **Why not a scheme that fits 32 bits.** Seconds since a recent epoch fit 32 bits but repeat as soon as a process makes more than one load per second (the chaos and e2e suites load several times a second); finer units overflow 32 bits within years; a random prefix breaks `run >= min_run`. The contract already allowed any integer from 1 to 2^53−1 (`z.int().min(1)`, JSON Schema `maximum: 9007199254740991`), so the narrowest type in use was the outlier: android kept `run` in a Kotlin `Int` (32 bits). That was a latent consumer bug, now fixed.
- **Determinism.** Only the run id reads the clock; it is not in the event envelope, so the replay hashes are unchanged (`test/determinism` passes as before). Tests that name run numbers pin the run clock to `() => 0` in their helpers (runs count 1, 2, 3 as before); the product default is tested on its own.
- **The clients, checked one by one with a test before any change:**
  - vote-service: exposed only through live-sim (it resumed because live-sim answered `resumed`); with the fix it starts over on the reset snapshot and drops the old play-through's votes. No code change.
  - tv-web: `z.int()` and JavaScript numbers hold 13-digit ids exactly; the new test (a wall-clock run sent back exactly on resume, replaced by the reset snapshot) passed before the fix. No change.
  - android `:core`: **exposed.** A 13-digit `run` did not decode into `Int`, so every snapshot was dropped as unreadable and the client never connected; the testkit's `StackClient.load` threw `NumberFormatException`. Three tests failed first; `run` is now `Long` in `Snapshot`, `Resumed`, `GameState`, `LiveClient`, `StackClient` and the instrumented harness.
  - ios MatchdayCore: Swift `Int` is 64-bit on every platform the app targets; the new tests (parser, live client, testkit) passed before the fix. No change.
- **Contracts:** no change. The schemas, the AsyncAPI documents and the examples are the same (run values 1 and 2 are still valid), every platform's pacts are byte-identical after their tests ran (they write example values, and live-sim's provider verification pins the run clock), `contracts:check` passes and `contracts:compat` reports no change, so no `CONTRACT_VERSION` bump.

After the fix CH-007 passes in both cases.

## Consequences

- Positive:
  - The R-03 rule (one vote per attempt, the replay for a retry) is now proven under real TCP resets and late delivery, and across a vote-service restart, not only through vote-service's own failure injection.
  - live-sim's resume and framing hold under repeated resets, tiny slices and cuts inside a frame, with an exact check of which frames survive a cut.
  - The burst at poll open has a measured baseline on a slow link and a bound from it.
  - The suite found a real product bug on its first run (CH-007), fixed the next day with tests on every platform.
- Negative:
  - One more Compose file and one more image to keep current; Toxiproxy is pinned and bumped deliberately, re-measuring CH-003.
  - Experiments that restart containers take seconds each and need Docker on the runner; they cannot run on GitHub's macOS runners (no Docker), which is fine: they test the services, not a platform.
  - Bandwidth and latency toxics act per connection, so CH-003 measures 1,000 slow connections, not one shared slow pipe.

## Not covered

- **The product clients.** tv-web, Android and iOS behind Toxiproxy, and how they render under these faults: phase 6B.
- **Clock skew** (R-05): phase 6B, through live-sim's test control and per-client clocks.
- **vote-service's own link to live-sim** is not behind a proxy, so a slow or cut live-sim link as vote-service sees it is tested only by vote-service's component tests (fake scheduler, `inject/disconnect`).
- **Below TCP.** Toxiproxy works on TCP streams: no single-packet loss or reordering at the IP level, no route changes, no real mobile radio. `slicer` and `limit_data` stand in for the effects a client sees.
- **Scale.** 1,000 votes on one machine is behaviour under a burst, not capacity (docs/not-tested.md).
- **R-13 around the close** under delay, and kill-switch changes during a fault (R-06): candidates for 6B.

## Alternatives considered

- **Extend net-switch with delays and partial writes.** It would duplicate a maintained, free tool, and mix a deterministic switch that three platforms' end-to-end suites depend on with probabilistic faults.
- **tc/netem in the containers.** Real packet loss and delay, but it needs `NET_ADMIN`, Linux-only tooling inside the images, and cannot cut a connection at an exact byte; Toxiproxy's API is simpler to drive from a test and works the same on Docker Desktop for Windows.
- **The community Node client for Toxiproxy.** One more dependency for a dozen endpoints; our typed client is smaller than its API surface and tested.
- **Run tv-web's logic as the client.** See decision 5: it heals gaps and batches per frame, which hides exactly what the experiments look for.

## Phase 6B: the real tv-web in a browser, and device clock skew (appended 2026-12-18)

6A drove the protocols with test clients. 6B asks what a **member sees**: the real tv-web, built and served by vite preview, in Chrome driven by Puppeteer, with Toxiproxy where the e2e suite puts tools/net-switch, and with the device clock wrong.

### Decisions

1. **Reuse the e2e harness through an entry point, do not copy it.** `tv-web/e2e/harness/index.ts` exports what another suite needs: `startPreview({ liveSimTarget, voteTarget })` (new `preview.ts`: the preview's proxy targets become parameters; the e2e global setup now calls it with net-switch's proxies), `launchBrowser`, `openSession(options, owned, env)` (the session's environment is a parameter instead of the e2e global setup's variable; a `beforeLoad(page)` hook runs before tv-web's first script), `newOwned` / `closeOwned`, `expectNoInvariantViolations` (the recorder's I1-I4), `dumpArtifacts` (another folder and Compose project), the DOM, vote and stack helpers. A session without a network switch gets `noNetSwitch()`, which rejects any use with a message. Nothing in the e2e tests changed and the suite passes 12/12 on the refactored harness. The parts that need no browser have unit tests in tv-web (`test/e2e-harness/entry.test.ts`); the rest is proven by the e2e suite and by CH-100.
2. **Vite starts outside Jest's sandbox.** Started inside a test, vite 8's bundler rejects the config's plugin objects (they come from Jest's VM realm): the same reason the e2e suite starts it in global setup. So the browser experiments have their own Jest config (`chaos/jest.browser.config.js`) whose global setup starts the preview (targets: Toxiproxy's live-sim 6000 and vote 6100) and one Chrome, and hands the session environment to the tests in `CHAOS_BROWSER_ENV`. The global setup imports `preview.ts` by relative path: Jest loads a global setup with Node's own resolution, which ignores `moduleNameMapper`. The runner starts Jest with `--experimental-vm-modules` (Puppeteer is ESM-only), as `tv-web/e2e/jest.cjs` does.
3. **Same guarantees as 6A.** Control calls (scene, clock, flags) go straight to the services. Toxics go through `withToxics` / `ToxicScope`, which can now also take a proxy down (Toxiproxy's "down": `disableProxy` / `enableProxy`, re-enabled in cleanup, checked afterwards). Each experiment checks the proxies are clean before it starts. `browserTest` checks every session's recorder at the end, and on failure writes the screenshot, the DOM, the recorder timeline, the console, the last control calls and the chaos project's compose logs to `chaos/reports/browser/<title>/`.
4. **The device clock skew** (`chaos/src/browser/clock-skew.ts`) is installed with `page.evaluateOnNewDocument`, so it runs in the document before any of the page's scripts. It replaces `Date` (constructor and `Date()` as a function), `Date.now` and `performance.timeOrigin` with readings off by the offset; dates built from a value, `Date.parse` and `Date.UTC` are unchanged. `performance.now()` is not touched: it is the page's monotonic clock (ms since it started), which a wrong wall clock does not move. CDP has no "offset the wall clock" command (`Emulation.setVirtualTimePolicy` pauses or fast-forwards time, it does not shift it), so the page-level patch is the robust option. **The probe (CH-100)** proves it in real Chrome: in tv-web's own page every source reads the offset (+1 h: `Date.now` and `new Date()` within 1 ms, `performance.timeOrigin + now()` within 2 ms, `Date()` within its whole second), the patch ran while the document was still loading with no script before it, and an unpatched page reads the real clock. The patch has 9 unit tests on a stand-in scope.
5. **Reading the screen at a server time.** tv-web shows server time from snapshots, event times and a `GET /time` sample once a second. With live-sim's manual clock, "what the member sees at t" is: after the page received the events up to t (CDP WebSocket frames) and a `/time` answer with `virtual_ms = t`, two animation frames later (`advanceAndSettle`). No sleep anywhere.
6. **Runner and CI.** `npm run chaos` runs two Jest batches per iteration (protocol CH-0nn, browser CH-1nn, tv-web built first); `npm run chaos -- CH-1` runs the browser ones (prefixes select groups). It samples memory during each batch (the chaos stack's containers with `docker stats`, every Chrome process, the machine) and writes the peaks to the summary and `memory.json`. `--previous <summary.json>` adds the previous run's verdict per experiment; in CI the workflow fetches the last completed chaos run's `chaos-reports` artifact with the workflow token (`actions: read`, `gh run list` / `gh run download`) and otherwise writes why it is not shown. The workflow installs Chrome with `npx puppeteer browsers install chrome` on every run (no cache: a stale cached browser is one more thing to rule out when a browser experiment fails), checks it starts, and runs on pull requests that change `tv-web/e2e/harness/**` too.
7. **Mobile skew is not run as an experiment.** Android `:core` and iOS MatchdayCore get time only from server samples and an injected monotonic clock, and a source rule test fails if any core main file reads the wall clock; the apps wire `SystemClock.elapsedRealtime()` and `ProcessInfo.systemUptime` (checked by reading: those files are outside the rules' scope). An emulator or simulator skew run would cost minutes (and macOS minutes) to show what the shared logic makes structural. Recorded in docs/not-tested.md.

### The experiments

| id | risk | fault | hypothesis |
|---|---|---|---|
| CH-100 | R-05 (precondition) | device clock +5 min, −5 min, +1 h; latency 600 ms on each proxy in turn | The skew patch runs before tv-web and every wall-clock source in the page reads the offset; tv-web reaches both services only through Toxiproxy. |
| CH-101 | R-05 | device clock +5 min, −5 min, +1 h | At ten fixed server times of full-match-demo the skewed devices show exactly what an unskewed one shows (match clock, period, score, ad break, countdown 0:30 / 0:15 / 0:01, poll open at 2 789 000 ms and results at 2 790 000 ms, feed, a vote at 2 775 000 ms counted). |
| CH-102 | R-02, R-04 | latency 800 ms + slicer 16±12 bytes on the live proxy from before the join | A member joining at t+2 730 000 ms reaches SYNC-001's screen; no event of seq ≤ 4 reaches the page as an event message; the goal is announced once. |
| CH-103 | R-01 | `limit_data` on the live proxy sized to the first t+0 message's frame (94 or 109 bytes), both arrival orders | The poll appears exactly once, never with the ad overlay, focus moves once; with poll_open first it waits for ad_break_end. |
| CH-104 | R-03 | `reset_peer` downstream on the vote proxy while the member votes | Vote sent, Voted; the retry carries the same key and gets the replay; one vote counted. |
| CH-105 | R-06 | Toxiproxy "down" on the live proxy while `polls.enabled` changes | Off while cut off: hidden by the second frame after the replayed flag_change, OK sends nothing. Off and on while cut off, poll open: the poll is back and a vote counts once (rule: ADR 0004 item 10). |
| CH-106 | R-05, R-03 | device clock +5 min and CH-104's fault | Exactly CH-104's outcome. |

### Measured (6B)

On the Windows 11 dev machine (Docker Desktop, Chrome 159 headless), 2026-12-18: each browser experiment seven times (a five-iteration run, `npm run chaos -- CH-1 --repeat 5`, and two full runs of all fourteen experiments, `npm run chaos`). **All seven passed 7 of 7**; the two full runs also passed every protocol experiment.

| id | numbers over 7 runs |
|---|---|
| CH-100 | `/live-sim/time` 8–15 ms without the toxic, 609–615 ms with 600 ms; `/vote/health` 610–613 ms with it. +1 h: `Date.now` off by 3 600 000 ms ± 1, `timeOrigin + now()` ± 2. |
| CH-101 | 10 screens per device, 3 skewed devices: **0 screens differ** from the unskewed device in every run; 8 feed items each, same order; every vote counted. |
| CH-102 | join to first snapshot on screen 2 180–2 343 ms; advance to poll visible 832–843 ms (the 800 ms latency); 5 event frames, none with seq ≤ 4. |
| CH-103 | [a] resume `since=1` (ad_break_end applied before the cut), 2 event frames; [b] resume `since=0` (poll_open arrived alone and was held), 3 frames (seq 2 again, dropped); every run: 1 appearance, 1 focus move, 1 reconnect. |
| CH-104 | every run: attempt 1 HTTP 502 (vite preview's answer to the reset) with the vote already stored, attempt 2 200 replay with the same key; 1 vote counted. |
| CH-105 | (a) poll hidden 247–262 ms after the proxy came back (tv-web's 250 ms first backoff), focus on `feed-list`, 0 vote requests. (b) applied 257–273 ms after; the poll stayed on screen in 5 runs and was hidden for one frame and came back in 2 (the off and on flag_change are separate messages; when the network splits them across a frame they render apart, as VOTE-003 allows for its two events); a vote counted once every time. |
| CH-106 | identical to CH-104 in every run; the page's clock read +300 001 ms during the vote. |

**Memory** (peaks while the browser batch ran): the chaos stack's three containers 133–364 MiB, Chrome 808–914 MiB in 13 processes (the browser plus one renderer per open tv-web page: CH-101 keeps four pages open), the whole machine 22.2–23.2 GB of 31.5 GB in use (an IDE and other programs included). Docker and Chrome together stay under 1.3 GB, so the protocol and browser batches can share one runner; they still run as separate Jest batches so each batch's memory is reported on its own. The Chrome figure counts every `chrome` process on the machine, so a desktop Chrome left open would be added in.

**Two test bugs, no product finding.** (1) The browser batch matched no file on Windows when selected by prefix (`CH-1`): Jest rewrites a backslash in a path pattern that is not followed by a regex metacharacter as a path separator on Windows (`replacePathSepForRegex`), so `\d` matched nothing there; exact ids have none, which is why 6A never hit it. A unit test now fails on any backslash in the selection, and the pattern uses `[0-9]`. (2) The CH-105 reappearance count started from "not visible", so it counted the poll's first appearance; it now counts over the whole recording.

### Not covered (6B)

- Android and iOS behind Toxiproxy, and their skew on a device (decision 7).
- Clock skew in realtime mode: the experiments run live-sim's manual clock, where tv-web's countdown is frozen between samples; in realtime mode tv-web adds `performance.now()` elapsed since the last sample, which the skew does not move (the realtime path is covered by tv-web's `server-clock` unit tests).
- Several members at once in browsers (each experiment drives one member at a time; CH-101 keeps four pages open but loads a new run for each).
- The vote proxy cut while the kill switch changes (CH-105 cuts only the live connection), and R-13's late vote under network delay: candidates for a later phase.
