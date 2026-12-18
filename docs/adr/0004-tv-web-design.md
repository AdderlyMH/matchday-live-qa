# ADR 0004: tv-web design

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

tv-web (phase 2A) is the TV client of Matchday Live: a 1920x1080 "10-foot" UI driven by a D-pad. It follows live-sim's event feed and vote-service's tally push, sends votes, and must get the live moments in the risk register right: a poll that opens in the same tick an ad break ends (R-01), joining mid-event (R-02), reconnecting during a vote (R-03), duplicates and out-of-order arrival (R-04), device clock skew (R-05), the kill switch (R-06), format changes (R-08) and D-pad focus and accessibility (R-11). Phase 2B adds Puppeteer end-to-end tests and plan-check on top, so everything a test needs to see must be reachable by shared element ids.

## Decision

1. **Stack.** React 19, Vite 8 (`@vitejs/plugin-react`), strict TypeScript, plain CSS, no UI framework, system fonts only and no external requests (works offline). Tests: Jest 30 with `jest-environment-jsdom`, the same `@swc/jest` transform as the other workspaces (TSX, automatic runtime), CSS imports stubbed; React Testing Library and user-event; jest-axe. ESLint adds `eslint-plugin-react-hooks` (recommended-latest, exhaustive-deps as an error) and `eslint-plugin-jsx-a11y` (strict) for tv-web, and forbids Node APIs in `tv-web/src`.

2. **Logic outside React.** Every rule lives in plain TypeScript, testable without a DOM:
   - `src/logic`: `messages` (zod), `live-client`, `vote-client`, `game-state` (pure reducer), `server-clock`, `vote-flow`, `focus-model` (pure functions), `scheduler`, `socket`.
   - `src/app`: `settings` (URL query), `api` (HTTP over an injected fetch), `view-model` (pure: what is visible), `app-store` (wires it all; React subscribes with `useSyncExternalStore`).
   - `src/components`: thin components that draw a view model. They hold no rules.

3. **Same origin only.** The page talks to `/live-sim/*` and `/vote/*` on its own origin; `vite` and `vite preview` proxy them (prefix stripped, WebSocket upgrades on, targets from `LIVE_SIM_URL` and `VOTE_URL`). Settings come from the query: `member`, `live`, `vote`.

4. **Poll config before poll_open (R-01).** live-sim gained `GET /polls` (every declared poll, works with the control API off). The live client fetches it before every connection without `since`, so when `poll_open` arrives the poll can render at once. A `poll_open` for a poll it does not know triggers one more fetch.

5. **Ordering and batching (R-01, R-04).** live-client tracks the highest accepted seq, drops anything at or below it, buffers events ahead of a gap and releases them in seq order, and forces a reconnect with `since` if a gap stays open for 2 s. Everything accepted before the next animation frame is handed over as **one batch**, which the store reduces and publishes as one change, so React commits once: `ad_break_end` and `poll_open` of one tick are painted together, in either arrival order. The frame is the batching boundary because it is the boundary the viewer sees; two messages of one tick that straddle a frame would still render in two commits, but live-sim writes them synchronously, back to back.

6. **Reconnect rules** exactly as live-sim's README: no `since` on the first connection and after close 4001; `since=<seq>&run=<run>` otherwise; `resumed` keeps state, a reset snapshot drops it; a `resumed` for another run is not trusted (start again from a snapshot). Backoff 250 ms doubling to 5 s. vote-client follows the same pattern for `/vote/live` and drops tallies with a lower version.

7. **Server time (R-05).** `server-clock` never reads the device wall clock. It is synced from snapshots and `GET /time` (every second) and moved forward by event times. In realtime mode it adds monotonic time (`performance.now`) since the last sample; in manual mode it is frozen. The countdown is `closes_at - serverNow`.

8. **Voting (R-03, R-13).** One `VoteFlow` per poll: one Idempotency-Key made at the first attempt (member, poll and 128 random bits from `crypto.getRandomValues`, which also works on plain http), reused on every retry. "Voted" only on 201 or 200. Network errors, 5xx and 409 `poll_not_open` retry up to 5 attempts with backoff; then "Could not send vote". After a failure only the same option can be sent again, with the same key, because the first attempt may have been committed. No second option is ever sent once a vote is sending or counted. The kill switch refuses votes and cancels a scheduled retry; an answer already in flight is still shown, because the server decides.

9. **Focus (R-11).** The screen is a row of focus groups (poll panel, then feed); Up/Down move inside a group, Left/Right between groups, Enter activates, Escape/Backspace are Back and never leave the page. When the layout changes, focus is reconciled: a group that shows new items claims focus (a new poll's first option, `poll-dismiss` after close); a vanished element hands focus to the nearest item in its group, then to `feed-list`. Keys are handled in one `keydown` listener; real DOM focus is moved with `element.focus()` after every commit.

10. **Poll panel visibility** is one pure function: poll open (or closed and not dismissed), no ad break, `polls.enabled` not false, config known. It is never visible while the ad overlay is.

11. **Overlay behind an interface.** `ad-overlay`, `poll-panel` and `connection-banner` are drawn by one `OverlayComponent` (`components/overlay`), chosen once by `selectOverlay()`. Phase 7 adds the rewrite there behind a flag for migration parity (R-07); only the first implementation exists now. *(Phase 7A, ADR 0015: `PlayerOverlay` now picks v1 or v2 on every render from the flag `overlay.v2`; `selectOverlay()` is gone.)*

12. **Tests.** Unit tests for every logic and app module with fake sockets, a fake scheduler on virtual time and a fake HTTP backend; component tests render the real store over those fakes and record the DOM at every React commit (Profiler) to prove no intermediate frame; jest-axe on five screen states; static checks on the stylesheet (AA contrast of every token pair, 6 px focus ring, no text under 32 px, no external URLs). Test names carry risk ids, not scenario ids (those belong to 2B). Coverage threshold 85 % lines and branches.

## Consequences

- The phase 2B end-to-end tests can rely on the shared element ids in [test-plan/element-ids.md](../../test-plan/element-ids.md) and on `?member=` to run several members.
- axe in jsdom cannot measure colour contrast or scrolling; the token-contrast test covers contrast until Puppeteer runs axe in a real browser.
- live-sim's `GET /time` does not report the realtime rate, so between one-second samples the countdown moves at 1x; at `LIVE_SIM_RATE=30` it jumps once a second. Acceptable for demos; tests run in manual mode.
- `selectOverlay()` takes no flag yet; phase 7 adds one. *(Done in phase 7A: ADR 0015.)*
