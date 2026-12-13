# ios

**Phase 4.** Native iOS client in Swift + SwiftUI.

What will live here:

- The Matchday Live member app, matching the Android feature set.
- Unit tests (XCTest) and UI tests (XCUITest).
- Every element a test touches has an `accessibilityIdentifier` that follows the shared id rule in `../test-plan/FORMAT.md`.

There is no Mac in this project: iOS is built and tested **only** on GitHub's macOS runners. See [ADR 0001](../docs/adr/0001-monorepo-and-native-clients.md). Owned by the iOS team.
