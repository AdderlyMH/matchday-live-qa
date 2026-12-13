# android

**Phase 3.** Native Android client in Kotlin + Jetpack Compose.

What will live here:

- The Matchday Live member app: event feed, score bar, live polls.
- Unit tests (JUnit), Compose UI tests and Espresso tests, with idling resources tied to live-sim's virtual clock instead of fixed sleeps.
- Every element a test touches has a `testTag` that follows the shared id rule in `../test-plan/FORMAT.md`.

Runs locally on the Windows dev machine (Android emulator with WHPX) and in CI on GitHub-hosted runners. Owned by the Android team.
