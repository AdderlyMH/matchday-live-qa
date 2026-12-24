# ADR 0001: Monorepo with native Kotlin and Swift clients

- **Status:** Accepted
- **Date:** 2026-12-13

## Context

Matchday Live is a portfolio project that shows senior SDET work on a live, cross-platform app. It has five parts that act as separate teams: live-sim, vote-service, tv-web, android and ios. The project must:

- show how one live behaviour is tested the same way on the web, Android and iOS;
- use the test tools that the real native member apps of a streaming product would use (Espresso and Compose UI tests, XCUITest);
- be built on a Windows 11 machine with **no Mac**;
- use **free services only**.

## Decision

1. **One monorepo**, with a top-level folder per part. Each folder has its own build, tests and README, as if owned by a separate team. Cross-team rules (shared test plan, contracts, plan-check) live at the top level, so a change that breaks another team shows up in the same PR.
2. **Native clients**: Kotlin + Jetpack Compose on Android and Swift + SwiftUI on iOS, **not React Native** or another cross-platform framework.
   - Espresso, Compose UI tests and XCUITest fit native apps directly, with full access to idling resources, test tags and accessibility identifiers.
   - It mirrors how large streaming products ship separate native member apps per platform, often built by separate teams. That is the setting where a shared, platform-neutral test plan matters most.
   - Writing the same scenario three times is the point: it shows how parity is kept and measured across platforms.
3. **iOS is CI-only.** With no Mac, the iOS app is built and tested only on GitHub's hosted macOS runners. The iOS suite on a PR runs only when `ios/` or shared contracts change, or by label, to save macOS minutes. Local iOS work is limited to editing Swift code.
4. **Free services only**: GitHub (public repo) and GitHub Actions hosted runners, Docker Desktop for local services, the Android emulator with WHPX, and static hosting on GitHub Pages for reports. No paid device farms, load generators or monitoring.
5. **AI agents in CI run on a subscription token**, and only when **triggered by hand or by a PR label**, never on every push. Plan limits make automatic runs on every event too costly; manual triggers also keep a human in charge of when an agent acts.

## Consequences

- Positive: each platform uses its standard tools; cross-platform coverage is visible in one plan-check matrix; one PR can change a contract and all its consumers.
- Negative: three client codebases to maintain; iOS feedback is slower (remote runner only) and cannot be debugged locally; macOS minutes are limited.
- Follow-ups: CI filters by path so each team's checks only run when needed; the iOS job uploads `.xcresult` bundles and screenshots so failures can be studied without a Mac.

## Update (phase 10, 2026-12-24)

Three things above were decided and **not built**: no path filter (every CI job, iOS included, runs on every pull request), no PR label that starts the iOS suite or an agent (agents start by hand), and therefore no "CI filters by path" follow-up. The separate teams are a way to lay out the code; one person built all of it.

## Alternatives considered

- **React Native / Flutter for mobile.** One codebase, but tests would go through Detox/Appium or the framework's own tools instead of Espresso and XCUITest, and it would not reflect separate native member apps.
- **A repo per part.** Closer to real team separation, but cross-repo contract changes and plan-check would need extra tooling, and the project would be harder to review as a portfolio.
- **Skip iOS.** Simpler, but it would remove the most interesting parity problem.
