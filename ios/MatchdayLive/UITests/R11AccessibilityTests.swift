import XCTest

/// R-11 on iOS: Xcode's accessibility audit (XCUIApplication
/// performAccessibilityAudit, iOS 17) on the five states a member sees:
/// pre-match, ad break, poll open, results and reconnecting. Every audit type
/// is on (.all: contrast, element detection, hit region, sufficient element
/// description, Dynamic Type, text clipped, trait); any issue fails the test.
/// The one exclusion: the debug-only test hook elements (testhook-*), which
/// exist only with -MATCHDAY_TEST_HOOKS and never in a release build.
/// Named with the risk id, not a scenario id: AXE-001 lists tv-web only.
@MainActor
final class R11AccessibilityTests: MatchdayUITestCase {
  private func audit(_ state: String) throws {
    steps.log("accessibility audit: \(state)")
    try app.performAccessibilityAudit(for: .all) { issue in
      // Returning true ignores the issue: only for test hook elements.
      issue.element?.identifier.hasPrefix("testhook-") == true
    }
  }

  func test_preMatchHasNoAccessibilityIssues() throws {
    try start(Env.fullMatch)
    waitForText("match-period", "Pre-match")
    try audit("pre-match")
  }

  func test_adBreakHasNoAccessibilityIssues() throws {
    try start(Env.vote003)
    waitForExists("ad-overlay")
    try audit("ad break")
  }

  func test_pollOpenHasNoAccessibilityIssues() throws {
    let s = try start(Env.vote003)
    try s.advanceTo(0)
    waitForExists("poll-panel")
    try audit("poll open")
  }

  func test_resultsHaveNoAccessibilityIssues() throws {
    let s = try start(Env.vote003)
    try s.advanceTo(0)
    waitForExists("poll-panel")
    try s.advanceTo(30000)
    waitForText("poll-results-label", "Results")
    try audit("results")
  }

  func test_reconnectingHasNoAccessibilityIssues() throws {
    try start(Env.vote003)
    try net.down()
    waitForText("connection-banner", "Reconnecting...")
    try audit("reconnecting")
    try net.up()
    waitForGone("connection-banner", timeout: Env.reconnectWait)
  }
}
