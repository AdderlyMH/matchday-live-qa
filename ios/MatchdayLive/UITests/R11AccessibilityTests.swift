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
  /// The handler only collects each issue (returning true, so the audit does
  /// not fail by itself); the issues are judged afterwards, on the main actor.
  /// That way the handler never reads a main-actor XCUIElement, whether or not
  /// the SDK marks it @Sendable. Every issue not on a testhook-* element fails
  /// the test, all of them in one message.
  private func audit(_ state: String) throws {
    steps.log("accessibility audit: \(state)")
    let found = AuditIssues()
    try app.performAccessibilityAudit(for: .all) { issue in
      found.add(issue)
      return true
    }
    var failures: [String] = []
    for issue in found.all {
      let id = issue.element?.identifier ?? ""
      if id.hasPrefix("testhook-") { continue }
      let element = id.isEmpty ? "(no identifier)" : id
      failures.append("\(element): \(issue.compactDescription). \(issue.detailedDescription)")
    }
    let list = failures.joined(separator: "\n")
    XCTAssertTrue(failures.isEmpty, "accessibility audit (\(state)), \(failures.count) issue(s):\n\(list)")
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

/// The issues one audit reported (its handler may run without the main actor).
private final class AuditIssues: @unchecked Sendable {
  private let lock = NSLock()
  private var issues: [XCUIAccessibilityAuditIssue] = []

  func add(_ issue: XCUIAccessibilityAuditIssue) { lock.withLock { issues.append(issue) } }

  var all: [XCUIAccessibilityAuditIssue] { lock.withLock { issues } }
}
