# CLAUDE.md: rules for this repo

Matchday Live is an invented live-sports companion app, used as a senior SDET portfolio project. Read [docs/test-strategy.md](docs/test-strategy.md) before changing tests.

## Rules

1. **Invented brands only.** No real streaming services, sports bodies, tournaments, teams, players or logos, in code, fixtures, screenshots or docs.
2. **The tests are the product.** Application code exists to be tested. Test code gets the same review, naming and structure standards as production code.
3. **Every test that implements a shared scenario carries its scenario id** in its name, following [test-plan/FORMAT.md](test-plan/FORMAT.md) (`VOTE-003: …` on web, `VOTE_003_…` on Android, `test_VOTE_003_…` on iOS). UI elements use the shared ids (`data-testid` / `testTag` / `accessibilityIdentifier`).
4. **No fixed sleeps in tests.** No `sleep`, `setTimeout` waits, `Thread.sleep` or `waitForTimeout`. Use live-sim's virtual clock, proper waits on conditions, Espresso idling resources or XCTest expectations.
5. **No fix without a repro.** Before fixing a bug, write a test that fails because of it. The fix makes it pass.
6. **Label every failure** as `product`, `test`, `environment` or `infra`, with the evidence.
7. **Never skip, disable or loosen a test to get green.** No `.skip`, `@Ignore`, `XCTSkip`, wider timeouts or weaker assertions to make CI pass. If a test must be quarantined, it needs an issue, an owner and an expiry date.
8. **Windows and PowerShell are the dev environment.** Write commands and scripts that work in PowerShell; use cross-platform npm scripts. iOS: the core and the network layer (`ios/Core`) and the app's platform-neutral code (`ios/MatchdayLive/Sources/Model`) build and test on Linux in Docker (`npm run ios:test`); the app itself, its simulator tests and the UI tests build and run only on GitHub's macOS runners (the UI tests' names and no-sleep rule are checked on Linux: `npm run ios:ui:check`).
9. **Never commit secrets.** No tokens, keys or `.env` files. `.claude/settings.local.json` stays local.
10. **Use `git push --set-upstream`**, not `-u`.
11. **Free services only.**
12. **Lint and typecheck pass from a clean checkout.** They never depend on a workspace's build output (`dist/`): a cross-workspace import (`@matchday/...`) is mapped to its source with `paths` in every tsconfig that covers the importing file. CI's node job lints and typechecks before it builds, which checks this; to check locally, delete the workspaces' `dist/` folders and run `npm run lint` and `npm run typecheck`.

## Layout

`live-sim/`, `vote-service/` (Node 24 + TypeScript) · `tv-web/` (React + Vite) · `android/` (Kotlin + Compose) · `ios/` (Swift: `ios/Core` holds MatchdayCore, MatchdayNet and MatchdayTestKit, tested on Linux in Docker; `ios/MatchdayLive` is the SwiftUI app, generated with XcodeGen from `ios/project.yml`, with its XCUITest suite in `ios/MatchdayLive/UITests`; `ios/mutations` holds the mutation patches) · `contracts/` (JSON Schemas generated from the providers' zod schemas, AsyncAPI documents, the consumer pacts of tv-web, vote-service, android and ios, the provider-state list, the drift, compatibility and pact file checks; ADR 0013; each platform's tests rewrite only their own pacts, so commit `contracts/pacts` with the change that altered them) · `test-plan/` (shared scenarios, plan-check, `parity/`: the migration parity comparer and `allowed-differences.yaml`, ADR 0015; the overlay v1 and v2 behind the flag `overlay.v2` on every client: tv-web runs both in `npm run e2e`, Android and iOS run the `parity_platforms` subset with both; `npm run parity -- --platform tv-web|android|ios` compares one platform's traces) · `tools/` (net-switch: the network switch for end-to-end tests; xcresult-to-junit: the iOS UI test results as JUnit for plan-check) · `chaos/` (Toxiproxy fault injection: `docker-compose.chaos.yml` is a separate Compose project; CH-0nn protocol experiments with protocol-level test clients (6A), CH-1nn the real tv-web in Chrome through `tv-web/e2e/harness/index.ts`, with device clock skew (6B); one file each; `npm run chaos` (`-- CH-1` for the browser ones), `npm run chaos:clear` for leftover toxics; ADR 0014) · `metrics/` · `agents/` · `docs/`.
