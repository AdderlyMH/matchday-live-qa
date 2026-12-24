# ADR 0006: tv-web end-to-end harness

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

Phase 2C implements the shared scenarios on tv-web as end-to-end tests: Puppeteer driving a built tv-web against the real live-sim and vote-service, so plan-check can read real results. The tests must recreate live moments exactly (same-tick events in both arrival orders, a lost vote answer, a vote after the close, a dropped network while events keep coming), never sleep, and leave enough evidence to triage a failure without a rerun.

## Decision

1. **One shared stack, one serial worker.** Tests run against the Docker Compose stack (`npm run compose:up`), not a stack per test. live-sim and vote-service are single shared servers (one virtual clock, one current run), so tests run one at a time (`maxWorkers: 1`). Isolation comes from the run: every session loads its live-sim scenario (a new run, which vote-service follows and resets on) and waits with `wait-for-seq { seq: 0, min_run }` before the browser opens, and every session uses its own browser context. The whole suite (twelve tests for eleven scenarios) takes about 20 s.

2. **A switchable TCP proxy instead of the browser's offline mode.** The member's network is cut with two TCP proxies in front of live-sim and vote-service; tv-web's preview server talks to them. DOWN destroys every open connection (sockets see close 1006, as with a real network drop) and refuses new ones; UP lets them through. We chose this over Chrome's offline emulation because: the proxy closes sockets that are already open at once and deterministically, which the scenarios need, while what offline emulation does to an open WebSocket is a browser detail we would have to keep verifying across Chrome versions (we did not test it); offline emulation is a browser feature, while the proxy cuts the network the same way for any client (Android and iOS end-to-end tests can reuse the idea); it is observable and controllable from the test (connection counts, refusals); and it leaves the test's own control-API calls untouched, because they go straight to the services. It needs no change in tv-web. **Update (phase 3B):** the proxy and its HTTP control moved to the `tools/net-switch` workspace (`SwitchableProxy`, `startNetControl`, `netSwitch`), which tv-web's harness imports and which also has a CLI the Android instrumented tests use on fixed ports (ADR 0008). Behaviour is unchanged.

3. **Recorder invariants on every DOM state.** A MutationObserver installed before the app loads checks four invariants at the end of every mutation batch: I1 ad overlay and poll panel never together (R-01), I2 focus never lost after ready (R-11), I3 no duplicate feed item (R-04), I4 no page error. Every test ends by asserting there was no violation, so these hold across all scenarios, not only where a step asks. The recorder also logs states with animation-frame numbers, announcer and vote-status texts, and removed feed items, so tests can check transient states ("Vote sent" then "Voted", the poll appears within one frame) without racing them.

4. **Waits on conditions only.** Selectors and page functions, `wait-for-seq`, WebSocket frames seen through CDP (to know a message reached the client before checking that nothing changed), and vote requests seen through request interception. A timeout bounds a hang; it is never the wait. ESLint enforces it for `e2e/`.

5. **Failure artifacts.** A wrapper around each test writes, on failure, a full-page screenshot, the HTML, the recorder log, the browser console, the last 50 control-API calls and the last minute of compose logs to `reports/e2e/<test title>/`, then rethrows. CI uploads them with the JUnit and plan-check reports.

6. **No retries yet.** A failure fails the run. Flaky tests are investigated, labelled and fixed (two were found and fixed before the suite landed, both test bugs). Visible retries, as the flake policy allows, can come with the flake report in phase 8. *(Phase 10: they did not. There are still no retries; the metrics count flakes across a person's re-runs, ADR 0016.)*

7. **Puppeteer is ESM-only.** Jest runs the suite with `node --experimental-vm-modules` through a small launcher (`e2e/jest.cjs`), which keeps the npm scripts identical in PowerShell and bash.

## Consequences

- The suite needs Docker and a browser, so it is its own CI job (`e2e-tv-web`); the Node job keeps plan-check in `--validate-only` mode, and the e2e job runs plan-check in full mode on its reports.
- Tests cannot run in parallel against one stack. When the suite grows, parallel stacks (one Compose project per worker) are the way to scale.
- The harness depends on the services' control APIs, which must never be exposed outside test stacks.
