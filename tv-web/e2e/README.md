# tv-web end-to-end suite

**Phase 2C: done.** One Puppeteer test per shared scenario that lists tv-web ([test-plan/scenarios](../../test-plan/scenarios)), run against the real Docker Compose stack (live-sim and vote-service) and a built tv-web. Each test follows its scenario's steps in order: events become live-sim clock advances, actions become real keyboard events, network switches or control-API calls, and every expected result becomes an assertion on shared element ids ([element-ids.md](../../test-plan/element-ids.md)) or on vote-service's HTTP API. Design: [ADR 0006](../../docs/adr/0006-e2e-harness.md).

## Run it

From the repo root, in PowerShell:

```powershell
npm ci
npx puppeteer browsers install chrome   # once: the browser Puppeteer drives
npm run compose:up                      # live-sim :4000 and vote-service :4100
npm run e2e                             # builds tv-web, runs the suite headless
npm run e2e:headed --workspace @matchday/tv-web   # the same with the browser visible
npm run plan-check                      # the scenario x platform matrix from the reports
npm run compose:down
```

`HEADED=1` (or the `e2e:headed` script) shows the browser. Pass Jest options after `--` to run part of the suite, from `tv-web/`: `node --experimental-vm-modules e2e/jest.cjs -c jest.e2e.config.cjs -t "VOTE-003"`. Run directly like this, the suite needs `tools/net-switch` built first (`npm run build --workspace @matchday/net-switch`): Jest loads `global-setup.ts` with Node's own resolution, which ignores `moduleNameMapper` and reads the package's `dist/`. The `e2e` scripts build it for you. (In PowerShell, avoid `|` in a pattern passed through `npm run`: cmd.exe reads it as a pipe.)

Reports: JUnit in `reports/junit/tv-web/e2e.xml` (test titles carry the scenario ids plan-check reads), failure artifacts in `reports/e2e/<test title>/`.

## How the harness works

| module (`e2e/harness/`)                  | what it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `global-setup.ts` / `global-teardown.ts` | Checks live-sim and vote-service answer `/health` (else: run `npm run compose:up`); starts two switchable TCP proxies in front of them and the network switch; starts `vite preview` of `tv-web/dist` on a free port with `LIVE_SIM_URL` and `VOTE_URL` pointing at the proxies; launches one Chrome. Teardown stops everything, also after failures.                                                                                                                                                                                                                                                                                                                                                               |
| `@matchday/net-switch`                   | The **network switch** (below): `SwitchableProxy` and `startNetControl` moved to [tools/net-switch](../../tools/net-switch/README.md) in phase 3B, imported from source.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `stack-client.ts`                        | Typed control-API helpers: `load` (returns the run), `advance(ms, arrival)`, `waitForSeq(seq, minRun)`, `injectDisconnect`, `injectDuplicate`, `setFlag`, `failNext`, `votes`, `poll`. Keeps the last 50 calls for the artifacts. `VirtualTimeline` turns a step's absolute `t+N ms` into `advance`'s delta.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `session.ts`                             | `startSession({ scenario, member?, arrival?, startAt? })`: loads the scenario (a new run), waits until vote-service follows it, optionally advances before the app opens (a late joiner), opens an isolated browser context at 1920x1080 with the recorder installed, opens tv-web for the member and waits until `app-root` is present, `connection-banner` absent and the first snapshot on screen. `advanceTo(t)` advances to a step time and waits (`wait-for-seq`) until vote-service applied what was emitted. `waitForFrames(text)` waits until the page received a WebSocket frame (CDP). `e2eTest(title, body)` wraps each test: invariant check at the end, artifacts on failure, contexts always closed. |
| `recorder.ts`                            | The in-page **recorder** (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `dom.ts`                                 | `byTestId`, `textOf`, `isVisible`, `focusedTestId`, `press(key)` (real keyboard events, then the next frame), `waitForText`, `waitForFocus`, `waitForGone`, `feedIds`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `votes.ts`                               | `watchVotes(page)` records every vote POST (Idempotency-Key, status, replay header); `holdVoteRequests(page)` holds them with request interception until `release()`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `axe.ts`                                 | axe in the real browser: tags `wcag2a`, `wcag2aa`, `wcag21aa`, `color-contrast` on; failures list the rule, the node and the contrast ratio.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `artifacts.ts`                           | Failure artifacts (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Every wait is on a condition (a selector, a page function, `wait-for-seq`, a WebSocket frame, a vote request); `WAIT_MS` (20 s) only bounds a hang. There are no sleeps (ESLint rejects them in `e2e/`, `page.waitForTimeout` included) and no retries.

## The harness as a library (phase 6B)

`e2e/harness/index.ts` exports the harness for other suites: `startPreview({ liveSimTarget, voteTarget })` (`preview.ts`: vite preview with its proxy targets as parameters; global setup uses it with the network switch's proxies), `launchBrowser()`, `openSession(options, owned, env)` with `newOwned` / `closeOwned` and a `beforeLoad(page)` hook that runs before tv-web's first script, `expectNoInvariantViolations`, `dumpArtifacts` (with another folder and Compose project), the DOM, vote and stack helpers. A session without a network switch gets `noNetSwitch()` (`net-stub.ts`), which rejects any use with a message. Its first user is chaos (CH-1nn experiments: the real tv-web behind Toxiproxy, [ADR 0014](../../docs/adr/0014-chaos-toxiproxy.md)). Vite must start outside Jest's test sandbox (its bundler rejects objects from Jest's VM realm), so a suite starts the preview in its global setup, as this one does. Unit tests of the parts that need no browser: `test/e2e-harness/entry.test.ts`.

## The recorder invariants

Installed with `evaluateOnNewDocument` before tv-web loads; it checks every committed DOM state (each MutationObserver batch):

| id  | invariant                                                                                     | risk |
| --- | --------------------------------------------------------------------------------------------- | ---- |
| I1  | `ad-overlay` and `poll-panel` are never present in the same DOM state.                        | R-01 |
| I2  | Once the app has been ready, `document.activeElement` is never the body: focus is never lost. | R-11 |
| I3  | No two elements share a `feed-item--<id>`.                                                    | R-04 |
| I4  | No `console.error`, uncaught error or unhandled rejection in the page.                        | —    |

Every test ends with `expectNoInvariantViolations(page)`. I4 watches the page's own JavaScript; browser network messages (a failed WebSocket while the network is down, a 409 vote answer) are not app errors and only go to the console log artifact. The recorder also logs the overlay/focus state per batch (with its animation frame number), every announcer and `poll-vote-status` text, and every feed item removed from the DOM; tests read these to check "Vote sent then Voted", "announced once", "the poll appears within one frame" and "the feed was not rebuilt".

## The network switch

The member's network is cut with two TCP proxies, one in front of live-sim and one in front of vote-service, that tv-web's preview server talks to. `session.net.down()` destroys every open connection through them (the browser's WebSockets see close 1006) and refuses new ones; `net.up()` lets connections through again, and the client reconnects on its own backoff. The test's control-API calls go straight to the services, so they are never cut. Why a proxy and not the browser's offline mode: ADR 0006. The proxy code lives in [tools/net-switch](../../tools/net-switch/README.md), shared with the Android instrumented tests.

## Add a scenario test

1. The scenario must exist in `test-plan/scenarios/` and list tv-web (`npm run plan-check -- --validate-only`).
2. Add `e2e/scenarios/<id>.e2e.ts` with `e2eTest('<ID>: <scenario title>', async (t) => { … })`. For `order: both`, two tests ending in ` [a]` (arrival `as_emitted`) and ` [b]` (`reversed_within_tick`, passed as `startSession({ arrival })`).
3. Start with `t.startSession({ scenario: '<live_sim_scenario>' })`, then translate each step in order: `await s.advanceTo(<at>)` for events, `press`, `s.net`, `s.stack` or `watchVotes` for actions, and an assertion per expected result, on shared ids only.
4. Run it 5 times in a row before the PR (a flaky test is a defect).

## Read the failure artifacts

`reports/e2e/<test title>/` (in CI: the `e2e-reports-…` artifact):

| file                          | what it holds                                                                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `error.txt`                   | The assertion and its stack.                                                                                                        |
| `screenshot.png`, `page.html` | The full page at the moment of failure.                                                                                             |
| `recorder.json`               | Invariant violations, the overlay/focus states with timestamps and frame numbers, announcements, vote statuses, removed feed items. |
| `console.log`                 | Every browser console line (network errors included).                                                                               |
| `control-calls.json`          | The last 50 control-API calls, with bodies, statuses and answers.                                                                   |
| `compose.log`                 | The last minute of `docker compose logs` (when docker is available).                                                                |

## Tests

Twelve tests for the eleven scenarios that list tv-web (VOTE-003 runs twice, `[a]` and `[b]`). VOTE-005 plays live-sim's `poll-during-ad-break` scenario, the only one where a poll opens while an ad break is still playing: it was added in phase 2C after a mutation test showed that a client ignoring the ad break when showing a poll passed every other scenario.
