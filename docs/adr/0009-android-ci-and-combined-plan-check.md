# ADR 0009: Android instrumented tests in CI, and one combined plan-check job

- **Status:** Accepted
- **Date:** 2026-12-15

## Context

Phase 3B built the Android instrumented suite (ADR 0008) and proved it on a local emulator; phase 3C runs it on every pull request on a free GitHub runner, against the real Docker Compose stack, and turns android on in plan-check. Until now plan-check ran in full mode inside the tv-web end-to-end job, on tv-web's reports only.

## Decision

1. **A separate `plan-check` job** (`needs: [node, e2e-tv-web, android-e2e]`, `if: always()`) is the single place that decides scenario coverage. It downloads `junit-tv-web` and `junit-android` into `reports/junit/<platform>/` and runs `npm run plan-check` with the committed config (`active_platforms: [tv-web, android]`). The node job keeps `--validate-only`, so a broken scenario file still fails fast. Running plan-check inside one platform's job cannot see the other platform's reports; a job that needs both, and runs even when a test job failed, shows the full matrix every time. plan-check writes `matrix.md` to the job summary itself (it reads `GITHUB_STEP_SUMMARY`), and the job uploads `reports/plan-check` as `plan-check-reports`.

2. **A missing report fails, never hides.** The download steps have `continue-on-error: true` only so a missing artifact does not end the job before plan-check runs; the folder then stays missing, and plan-check fails with "no JUnit reports for active platform" and every P0 cell MISSING (proven locally in phase 3C by removing `reports/junit/android`).

3. **Fixed artifact names with `overwrite: true`:** `junit-tv-web`, `e2e-failures`, `junit-android`, `android-failures` (failure artifacts, `app/build/reports`, the net-switch log), `plan-check-reports`. No run attempt in the name, so "re-run failed jobs" replaces the artifact and the plan-check job reads the newest one.

4. **Emulator image: API 37.2, `google_apis_ps16k`, x86_64.** sdkmanager offers x86_64 Google APIs images up to `android-37.0` (4 KB pages) and `android-37.2` with 16 KB pages (`google_apis_ps16k`); 37.2 is the same platform as the local Pixel_10_Pro AVD (API 37, Android 17, 16 KB pages, Play Store), so CI and local differ only by the Play Store. reactivecircus/android-emulator-runner@v2 (v2.38.0) passes `api-level` straight into the package names (`platforms;android-37.2`, `system-images;android-37.2;google_apis_ps16k;x86_64`) and lists `google_apis_ps16k` as a target. The action runs each line of `script` as its own command, so the suite is one line: `node android/run-instrumented.mjs` (which turns animations off and restores them itself; the action's `disable-animations` is off).

5. **KVM** is enabled with the udev rule the action's README documents, so the emulator runs hardware-accelerated on the Linux runner.

6. **net-switch runs on the runner**, started in the background (`npm run net-switch`, logged to `reports/android/net-switch.log`) after the stack and before the emulator; the job waits until `GET http://127.0.0.1:5900/state` answers (curl with a bounded retry, 60 attempts) and fails with the log if it never does. The emulator reaches the runner's 127.0.0.1 as 10.0.2.2, exactly as on a dev machine, so nothing binds elsewhere.

7. **No AVD cache yet.** Every run downloads the system image and cold-boots. Caching (the action's documented snapshot cache) comes once the first runs show where the time goes. **The job duration is unknown until the first CI run**; `timeout-minutes: 45` only bounds a hang.

8. **No retries** of failing tests, as everywhere (docs/test-strategy.md).

9. **The android-unit job** now also runs `verifyScenarioNames`, `verifyNoFixedSleeps` (they ran only under `check`, which CI does not call) and `assembleDebugAndroidTest` (the instrumented tests compile without an emulator), so a naming or sleep violation fails in minutes, before the emulator job.

10. **SYNC-002's reconnect wait (phase 3C finding, environment).** Run alone ten times on the local emulator, SYNC-002 took 8 to 20 s. Handshake logging (an application interceptor; OkHttp skips network interceptors for WebSockets) showed the cause: in the slow runs one WebSocket connect started while the network was DOWN never completed and failed after OkHttp's 10 s connect timeout (`SocketTimeoutException: failed to connect … after 10000ms`); the app then reconnected on its backoff at once. Every slow run had exactly one such connect, no fast run had one. Single connects from the emulator shell were always refused in about 0.5 s, so it is the emulator's user-mode NAT with two connects in flight, not the app. The app behaves as designed (backoff 250 ms to 5 s, ADR 0007, plus OkHttp's default connect timeout); the test waits on the right condition. The wait after the network comes back is now bounded by `Env.RECONNECT_WAIT_MS` (30 s: 10 s connect timeout + 5 s maximum backoff + handshake, with margin) instead of the generic 20 s.

11. **The CI emulator has a small screen (first CI run, test bug).** With no `profile`, the action creates an AVD with a 320x640 screen; the local Pixel_10_Pro is 1280x2856. SYNC-001 failed on CI with `feed-item--evt-0005 never appeared`: with the poll open, the lazy feed had room for one row, so the older row was never composed, while the app had applied it. Reproduced locally with `adb shell wm size 320x640` and `wm density 160`. The harness now checks the feed by scrolling the list (`feedIds`, `feedHas`, `waitForFeedItem`, `assertFeedItemOnce`) instead of by what happens to be on screen, so the tests hold on any screen size. The small screen stays in CI on purpose: it covers small phones. The 320x640 screen stays on purpose, and a test now owns it: `R11SmallScreenLayoutTest` (phase 3D) runs on that screen (a no-op on CI, where the screen already is 320x640; locally it sets it with `wm size` and `wm density` and restores it) and fails if, with a poll open or its results showing, the feed is less than one full row, a poll control cannot be brought into view, or ATF reports anything. The layout rule it checks is in ADR 0007. The same run showed the failure artifacts were captured after the activity had closed (a home-screen screenshot): the rule now captures them before teardown, and adds steps.txt (the whole step log) and env.txt (screen size, density, API level).

## What is proven only when CI runs

Proven locally (phase 3C): every step of the android-e2e job in order on the dev machine (stack, net-switch with the same start-and-wait commands, the instrumented suite through `run-instrumented.mjs`), tv-web's e2e, plan-check with the committed config passing with both platforms, and failing when android's reports are missing; actionlint on the workflow. Only a CI run proves: the KVM step, the 37.2 `google_apis_ps16k` image downloading and booting on the runner, the emulator reaching the runner's 127.0.0.1 as 10.0.2.2, the artifact upload and download between jobs (names, `overwrite`, a missing artifact), the job summary, and the duration.

## Consequences

- A pull request is green only when both platforms pass every P0 scenario they list, in one matrix.
- The emulator job is the slowest; caching and splitting come with evidence from real runs.
