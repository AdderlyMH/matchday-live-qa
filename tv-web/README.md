# tv-web

**Phase 2A: done.** The TV client of Matchday Live: a 1920x1080 "10-foot" React app driven by a remote (D-pad). It follows [live-sim](../live-sim/README.md)'s match feed and [vote-service](../vote-service/README.md)'s live tallies, shows the score, a match feed, the ad break and live polls, and sends votes safely across reconnects. End-to-end Puppeteer tests: [e2e/README.md](e2e/README.md) (phase 2C).

Owned by the TV web team (a role: one person built every part). React 19, Vite 8, strict TypeScript, plain CSS, Jest + React Testing Library + jest-axe. Design decisions: [ADR 0004](../docs/adr/0004-tv-web-design.md). No external fonts, CDNs or analytics: it works offline.

![tv-web with a poll open](../docs/img/tv-web-poll.png)

## Run it

From the repo root, in PowerShell:

```powershell
npm ci
npm run compose:up                 # live-sim :4000 and vote-service :4100 (control APIs on)
npm run dev --workspace tv-web     # http://127.0.0.1:5173
```

Then drive the show with the control API (see live-sim's README), for example:

```powershell
$sim = 'http://127.0.0.1:4000'; $json = @{ ContentType = 'application/json' }
Invoke-RestMethod -Method Post "$sim/control/load" @json -Body (@{ scenario = 'vote-003-poll-on-ad-break-end' } | ConvertTo-Json)
# open http://127.0.0.1:5173/?member=member-a: ad break playing
Invoke-RestMethod -Method Post "$sim/control/advance" @json -Body (@{ ms = 0 } | ConvertTo-Json)       # ad ends, poll opens
# press Down, then Enter: "Vote sent", then "Voted"
Invoke-RestMethod -Method Post "$sim/control/advance" @json -Body (@{ ms = 30000 } | ConvertTo-Json)   # poll closes: results
npm run compose:down
```

| script                               | what it does                                                 |
| ------------------------------------ | ------------------------------------------------------------ |
| `npm run dev --workspace tv-web`     | Vite dev server on 127.0.0.1:5173, with the proxy.           |
| `npm run build --workspace tv-web`   | Typecheck, then build to `tv-web/dist`.                      |
| `npm run preview --workspace tv-web` | Serves the build on 127.0.0.1:4173, with the same proxy.     |
| `npm test --workspace tv-web`        | All tests.                                                   |
| `npm run test:ci --workspace tv-web` | With coverage (threshold 85 % lines and branches) and JUnit. |

The browser only talks to its own origin. `vite` and `vite preview` proxy `/live-sim/*` to `LIVE_SIM_URL` (default `http://127.0.0.1:4000`) and `/vote/*` to `VOTE_URL` (default `http://127.0.0.1:4100`), prefix stripped, WebSockets included.

## Query settings

| parameter | default     | meaning                                                   |
| --------- | ----------- | --------------------------------------------------------- |
| `member`  | `member-a`  | The member who votes (1–64 letters, digits or `. _ : -`). |
| `live`    | `/live-sim` | live-sim base: a same-origin path or an http(s) URL.      |
| `vote`    | `/vote`     | vote-service base: a same-origin path or an http(s) URL.  |

An invalid value falls back to its default. Example: `http://127.0.0.1:5173/?member=member-b`.

## D-pad keys

| key                    | remote       | does                                               |
| ---------------------- | ------------ | -------------------------------------------------- |
| ArrowUp / ArrowDown    | up / down    | Move within the poll options (clamped, no wrap).   |
| ArrowLeft / ArrowRight | left / right | Move between the poll panel and the feed.          |
| Enter                  | OK           | Vote for the focused option, or close the results. |
| Escape / Backspace     | Back         | Focus the feed. Never leaves the page.             |

Focus rules: a new poll focuses its first option; a closed poll focuses `poll-dismiss`; dismissing focuses `feed-list`; when the focused element disappears (ad break, kill switch), focus moves to the nearest element left, then to `feed-list`. Focus is never lost and the 6 px focus ring is never removed.

## Element ids

`app-root`, `connection-banner`, `score-bar`, `score-home`, `score-away`, `match-clock`, `match-period`, `player-surface`, `player-state`, `ad-overlay`, `feed-list`, `feed-item--<event id>`, `poll-panel`, `poll-question`, `poll-option--<option id>`, `poll-count--<option id>`, `poll-countdown`, `poll-vote-status`, `poll-results-label`, `poll-dismiss`, `announcer`. Meanings: [test-plan/element-ids.md](../test-plan/element-ids.md).

## Architecture

- **`src/logic`**: plain TypeScript, no React. `messages` (zod, loose parsing), `live-client` (resume rules, dedupe, ordering, gap timeout, one batch per frame), `vote-client` (tallies by version), `game-state` (pure reducer), `server-clock` (server time, never the device clock), `vote-flow` (idempotent vote with retries), `focus-model` (pure D-pad rules), `scheduler` and `socket` (injected, so tests fake them).
- **`src/app`**: `settings` (query), `api` (HTTP), `view-model` (pure: what is visible), `flags` (the `overlay.v2` reader), `app-store` (wires the clients, reducer, clock, votes and focus; one notification per batch).
- **`src/components`**: thin React components drawing the view. The overlay (`ad-overlay`, `poll-panel`, `connection-banner`, and the ad break's `player-state` text) sits behind one interface in `components/overlay`, with two implementations (phase 7A, [ADR 0015](../docs/adr/0015-overlay-migration-parity.md)):
  - **v1**, `ClassicOverlay`: the original, unchanged. The default and the kill switch.
  - **v2**, `v2/LayeredOverlay`: the rewrite, selected by the flag `overlay.v2`. One layer element owns everything over the player; one decision (`topLayer`) puts up the ad cover or the poll card, never both by construction; rows are memoised descriptors (`usePollRows`, `PollChoice`); activation goes through a stable callback; every text is in `v2/copy.ts`. Same shared ids, texts, focus targets, accessibility names and requests as v1: the only differences are listed in [test-plan/parity/allowed-differences.yaml](../test-plan/parity/allowed-differences.yaml).
  - `PlayerOverlay` draws the version the view asks for on every render: the flag comes from the snapshot and every `flag_change` (`view.overlayVersion`, never cached at startup, R-06). Missing, false, unknown or malformed means v1. A flip swaps the overlay at the next frame mid ad break or mid poll; App puts DOM focus back on the element with the same focus id in the same commit. `app-root` carries `data-overlay-version`.

## Tests

| suite              | what it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/unit`        | Every logic and app module with fake sockets, a virtual-time scheduler and a fake backend: resume, reset, 4001, duplicates, out-of-order, gap timeout, burst batching, unknown messages (R-01–R-04, R-08); vote retries with one key, 409 cases, no second option, kill switch (R-03, R-06, R-13); focus rules (R-11); server clock (R-05); every event type in the reducer.                                                                                                                                                                                                                                                            |
| `test/component`   | The real store and App over the fakes. Every React commit is recorded: `ad_break_end` + `poll_open` in either arrival order commit once, never with both overlays, never with neither (R-01). D-pad down + Enter sends exactly one vote; kill switch; focus after close and dismiss; banner; announcer. Phase 7A: `overlay-flag` (which overlay is drawn; flips v1 → v2 → v1 mid ad break and mid poll keep the ad, the waiting poll, focus, the vote in flight and the announcer), `overlay-parity` (ten scripted shows played with the flag off and on, compared step by step with the parity comparer and allowed-differences.yaml). |
| `test/a11y`        | jest-axe on pre-match, ad break, poll open, poll results and reconnecting: zero violations (plus a check that the axe check can fail); the same with overlay v2, and its accessible names (WCAG 2.5.3). Stylesheet checks: AA contrast of every text/background token pair, the 6 px focus ring, no text under 32 px, no external URLs.                                                                                                                                                                                                                                                                                                 |
| `test/e2e-harness` | Unit tests of the end-to-end harness: the switchable proxy, the stack client, the recorder, the small helpers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `e2e/`             | End to end with Puppeteer against the Compose stack: one test per shared scenario that lists tv-web, with recorder invariants on every DOM state; each runs again with overlay v2 (`[overlay.v2]`) and writes a parity trace. See [e2e/README.md](e2e/README.md).                                                                                                                                                                                                                                                                                                                                                                       |

`test/unit/flags.test.ts` covers the flag reader. `test/component/agent-made.test.tsx` holds tests proposed by the bug-to-tests agent and adopted after review (ADR 0019). Mutation runs of the rewrite: `npm run mutations:overlay` (`mutations/overlay-v2.mjs`, the table in ADR 0015).

Reports: `reports/junit/tv-web/unit.xml`, `reports/coverage/tv-web/`. Test names carry risk ids; scenario ids (`VOTE-003: …`) are for the end-to-end tests. Tests never sleep: they step a fake scheduler and wait on conditions.
