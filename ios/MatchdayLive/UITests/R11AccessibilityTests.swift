import XCTest

/// R-11 on iOS: Xcode's accessibility audit (XCUIApplication
/// performAccessibilityAudit, iOS 17) on the five states a member sees:
/// pre-match, ad break, poll open, results and reconnecting. Every audit type
/// is on (.all: contrast, element detection, hit region, sufficient element
/// description, Dynamic Type, text clipped, trait); any issue fails the test.
/// Three exclusions, each scoped as narrowly as the audit allows (ADR 0012):
/// - the debug-only test hook elements (testhook-*), which exist only with
///   -MATCHDAY_TEST_HOOKS and never in a release build;
/// - the announcer's Dynamic Type and text-clipped issues only: it is the
///   visually hidden 1 pt live region (android: 1 dp, which ATF's default set
///   accepts), VoiceOver hears its text through an announcement, and the same
///   text is on screen in the feed or the poll. Every other audit type still
///   applies to it (first CI run: those two were its only issues);
/// - connection-banner's "Label not human-readable" only (audit type
///   sufficient element description): its text "Reconnecting..." is the
///   shared scenario text of every platform (SYNC-002, element-ids.md), and
///   the UI tests read it from the label. Every other issue on the banner,
///   and every other element's description issues, still fail.
/// Named with the risk id, not a scenario id: AXE-001 lists tv-web only.
@MainActor
final class R11AccessibilityTests: MatchdayUITestCase {
  /// The handler only collects each issue (returning true, so the audit does
  /// not fail by itself); the issues are judged afterwards, on the main actor.
  /// That way the handler never reads a main-actor XCUIElement, whether or not
  /// the SDK marks it @Sendable. Every issue not excluded above fails the
  /// test, all of them in one message, each with the element's id and label.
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
      if id == "announcer" && (issue.auditType == .dynamicType || issue.auditType == .textClipped) { continue }
      if id == "connection-banner" && issue.auditType == .sufficientElementDescription
        && issue.compactDescription == "Label not human-readable"
      {
        continue
      }
      let type = Self.name(of: issue.auditType)
      let what = "[\(type)]: \(issue.compactDescription). \(issue.detailedDescription)"
      guard let found = issue.element else {
        // The audit names no element: it found the issue on something it
        // could not map back to the screen (runs 2 and 3: every issue).
        failures.append("(the audit gave no element) \(what)")
        continue
      }
      let element = id.isEmpty ? "(no identifier)" : id
      failures.append("\(element) \"\(found.label)\" frame \(found.frame) \(what)")
    }
    let list = failures.joined(separator: "\n")
    XCTAssertTrue(failures.isEmpty, "accessibility audit (\(state)), \(failures.count) issue(s):\n\(list)")
  }

  /// The audit type's name for the failure message (its raw value if it is none of these).
  private static func name(of type: XCUIAccessibilityAuditType) -> String {
    let names: [(XCUIAccessibilityAuditType, String)] = [
      (.contrast, "contrast"), (.elementDetection, "elementDetection"), (.hitRegion, "hitRegion"),
      (.sufficientElementDescription, "sufficientElementDescription"), (.dynamicType, "dynamicType"),
      (.textClipped, "textClipped"), (.trait, "trait"),
    ]
    return names.first { $0.0 == type }?.1 ?? "type \(type.rawValue)"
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
