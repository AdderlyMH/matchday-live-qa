import MatchdayTestKit
import XCTest

/// The overlay a run starts with (test-plan/FORMAT.md, "Parity runs").
enum Overlay: String {
  case v1, v2

  /// live-sim flags set at load: none for v1 (the scenario declares overlay.v2 false).
  var flags: [String: Bool] { self == .v2 ? ["overlay.v2": true] : [:] }
}

/// A run that writes a parity trace: the scenario (VOTE-003) and its arrival variant (a, b or nil).
struct Traced {
  let scenario: String
  var variant: String? = nil
}

/// Records one parity trace (test-plan/parity/README.md, format 1) for one
/// run (phase 7B, R-07, docs/adr/0015): a step per action (launch, clock
/// advance, flag change, tap, VoiceOver swipe, escape), closed just before the
/// next action, once the app has SETTLED: testhook-clock shows the current
/// virtual time (so countdown and clock are final), then two accessibility
/// snapshots in a row are equal. Every wait is a condition, bounded by
/// Env.wait. The elements come from one accessibility snapshot of the app;
/// focus, announcements, invariants, vote requests and the overlay version
/// from the debug-only hook elements. The trace is attached to the result
/// bundle as JSON ("parity-trace <file>", kept always); `xcresult-to-junit
/// parity` writes it to reports/parity/ios/. iOS records vote requests only
/// (the vote hook), no other request and no WebSocket: test-plan/parity/README.md.
@MainActor
final class ParityTracer {
  private unowned let test: MatchdayUITestCase
  private let traced: Traced
  private let overlay: Overlay
  private let name: String
  private var steps: [TraceStep] = []
  private var label: String?
  private var requests = TraceRequests()
  private var votesBefore = 0
  private var violationsBefore = 0
  private var announcementsBefore = 0
  private var focusBefore: String?
  private var announcerBefore: String?

  /// live-sim's virtual time now (t+N ms).
  var virtualNow = 0

  init(test: MatchdayUITestCase, traced: Traced, overlay: Overlay, name: String) {
    self.test = test
    self.traced = traced
    self.overlay = overlay
    self.name = name
  }

  /// Closes the open step (if any) and opens one for [action].
  func step(_ action: String) {
    if label != nil { close(settle: true) }
    label = action
    votesBefore = test.hookVotes.votes.count
    violationsBefore = Self.violationCount(test.hookValue(Hook.violations))
    announcementsBefore = test.hookFrames.announcement.count
    focusBefore = test.focusedId.isEmpty ? nil : test.focusedId
    announcerBefore = test.text("announcer")
  }

  /// Names the open step once its action is known (an advance names what it emitted).
  func describe(_ action: String) { label = action }

  /// Closes the last step and builds the trace; after a failure the step is captured as it is.
  func finish(failed: Bool) -> Trace {
    if label != nil { close(settle: !failed) }
    return Trace(
      platform: "ios", scenario: traced.scenario, variant: traced.variant, overlay: overlay.rawValue, test: name,
      steps: steps)
  }

  /// Attaches [trace] to the result bundle under [name] (default: its file name).
  func attach(_ trace: Trace, name: String? = nil) {
    guard let data = try? trace.json() else { return }
    let attachment = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
    attachment.name = "parity-trace \(name ?? trace.fileName)"
    attachment.lifetime = .keepAlways
    test.add(attachment)
  }

  // MARK: settle and capture

  private func settle() {
    let now = "\(virtualNow)"
    test.waitUntil("parity settle: the app has t+\(virtualNow)ms", detail: test.hookValue(Hook.clock)) {
      self.test.hookValue(Hook.clock) == now
    }
    var last = capture()
    test.waitUntil("parity settle: two equal snapshots") {
      let next = self.capture()
      defer { last = next }
      return next == last
    }
  }

  private func close(settle: Bool) {
    if settle { self.settle() }
    let seen = capture()
    let votes = test.hookVotes.votes
    let newVotes = votes.count > votesBefore ? Array(votes[votesBefore...]) : []
    let violations = test.hookValue(Hook.violations)
    let announcements = test.hookFrames.announcement
    let focus = test.focusedId.isEmpty ? nil : test.focusedId
    steps.append(
      TraceStep(
        index: steps.count,
        label: label ?? "",
        overlayVersion: test.hookValue(Hook.overlay),
        order: seen.order,
        elements: seen.elements,
        focus: focus,
        focusPath: collapseRepeats([focusBefore, focus]),
        announcer: test.text("announcer"),
        announced: newAnnouncements(
          before: announcerBefore,
          seen: announcements.count > announcementsBefore ? Array(announcements[announcementsBefore...]) : []),
        invariants: countInvariants(
          newViolations: max(0, Self.violationCount(violations) - violationsBefore),
          first: violations.split(separator: ":", maxSplits: 1).dropFirst().first.map(String.init)),
        requests: newVotes.map { requests.vote(path: $0.path ?? "", key: $0.key, body: $0.body) },
        connections: []
      ))
    label = nil
  }

  struct Seen: Equatable {
    var order: [String] = []
    var elements: [String: TraceElement] = [:]
  }

  /// What the screen shows now, by shared id, from one accessibility snapshot of the app.
  func capture() -> Seen {
    var seen = Seen()
    guard let root = try? test.app.snapshot() else { return seen }
    func walk(_ node: XCUIElementSnapshot, _ path: String) {
      let id = node.identifier
      let shared = Self.isShared(id)
      if shared {
        seen.order.append(id)
        if seen.elements[id] == nil {
          var attrs: [String: String] = ["enabled": node.isEnabled ? "true" : "false"]
          if node.isSelected { attrs["selected"] = "true" }
          if let value = node.value.map({ "\($0)" }), !value.isEmpty { attrs["value"] = value }
          seen.elements[id] = TraceElement(
            tag: Self.typeName(node.elementType), path: path.isEmpty ? "/" : path,
            visible: !node.frame.isEmpty, text: node.label, attrs: attrs)
        }
      }
      let childPath = shared ? id : (path.isEmpty ? "" : "\(path)>\(Self.typeName(node.elementType))")
      for child in node.children { walk(child, childPath) }
    }
    walk(root, "")
    return seen
  }

  private static func violationCount(_ value: String) -> Int {
    Int(value.split(separator: ":", maxSplits: 1).first.map(String.init) ?? "") ?? 0
  }

  /// The shared ids of test-plan/element-ids.md: exact ids and the --<key> families.
  static let exactIds: Set<String> = [
    "app-root", "connection-banner", "score-bar", "score-home", "score-away", "match-clock", "match-period",
    "player-surface", "player-state", "ad-overlay", "feed-list", "poll-panel", "poll-question", "poll-countdown",
    "poll-vote-status", "poll-results-label", "poll-dismiss", "announcer",
  ]
  static let families = ["feed-item--", "poll-option--", "poll-count--"]

  static func isShared(_ id: String) -> Bool {
    exactIds.contains(id) || families.contains { id.hasPrefix($0) && id.count > $0.count }
  }

  static func typeName(_ type: XCUIElement.ElementType) -> String {
    switch type {
    case .button: return "button"
    case .staticText: return "staticText"
    case .other: return "other"
    case .scrollView: return "scrollView"
    case .window: return "window"
    case .application: return "application"
    case .image: return "image"
    default: return "type\(type.rawValue)"
    }
  }
}
