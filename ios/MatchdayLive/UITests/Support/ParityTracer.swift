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
  /// The step's start state: the previous step's last snapshot (taken just before
  /// this step's action), or a fresh one for the first step.
  private var before: Snapshot?
  private var lastSnapshot: Snapshot?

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
    before = lastSnapshot ?? take()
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

  /// The settled screen: testhook-clock shows the current virtual time and two
  /// snapshots in a row agree. One snapshot per poll, with the hook values in it
  /// (the first macOS run: a separate query per hook value cost 2-6 s a step).
  private func settled() -> Snapshot {
    let now = "\(virtualNow)"
    var last = take()
    var result = last
    test.waitUntil("parity settle: t+\(virtualNow)ms and two equal snapshots", detail: last.hook(Hook.clock)) {
      let next = self.take()
      defer { last = next }
      result = next
      return next.hook(Hook.clock) == now && next.seen == last.seen
    }
    return result
  }

  private func close(settle: Bool) {
    let end = settle ? settled() : take()
    let start = before ?? end
    let votes = HookVotes(json: end.hook(Hook.votes)).votes
    let votesBefore = HookVotes(json: start.hook(Hook.votes)).votes.count
    let newVotes = votes.count > votesBefore ? Array(votes[votesBefore...]) : []
    let violations = end.hook(Hook.violations)
    let announcements = HookFrames(json: end.hook(Hook.frames)).announcement
    let announcementsBefore = HookFrames(json: start.hook(Hook.frames)).announcement.count
    let focus = end.hook(Hook.focus).isEmpty ? nil : end.hook(Hook.focus)
    let focusBefore = start.hook(Hook.focus).isEmpty ? nil : start.hook(Hook.focus)
    steps.append(
      TraceStep(
        index: steps.count,
        label: label ?? "",
        overlayVersion: end.hook(Hook.overlay),
        order: end.seen.order,
        elements: end.seen.elements,
        focus: focus,
        focusPath: collapseRepeats([focusBefore, focus]),
        announcer: end.seen.elements["announcer"]?.text,
        announced: newAnnouncements(
          before: start.seen.elements["announcer"]?.text,
          seen: announcements.count > announcementsBefore ? Array(announcements[announcementsBefore...]) : []),
        invariants: countInvariants(
          newViolations: max(0, Self.violationCount(violations) - Self.violationCount(start.hook(Hook.violations))),
          first: violations.split(separator: ":", maxSplits: 1).dropFirst().first.map(String.init)),
        requests: newVotes.map { requests.vote(path: $0.path ?? "", key: $0.key, body: $0.body) },
        connections: []
      ))
    lastSnapshot = end
    label = nil
  }

  struct Seen: Equatable {
    var order: [String] = []
    var elements: [String: TraceElement] = [:]
  }

  /// One accessibility snapshot: the shared elements, and the debug hook elements' values.
  struct Snapshot {
    var seen = Seen()
    var hooks: [String: String] = [:]

    func hook(_ id: String) -> String { hooks[id] ?? "" }
  }

  /// What the screen shows now, by shared id (one accessibility snapshot).
  func capture() -> Seen { take().seen }

  /// One snapshot of the app: every shared element and every testhook-* value.
  private func take() -> Snapshot {
    var snapshot = Snapshot()
    guard let root = try? test.app.snapshot() else { return snapshot }
    func walk(_ node: XCUIElementSnapshot, _ path: String) {
      let id = node.identifier
      if id.hasPrefix("testhook-") {
        snapshot.hooks[id] = node.value.map { "\($0)" } ?? ""
      }
      let shared = Self.isShared(id)
      if shared {
        snapshot.seen.order.append(id)
        if snapshot.seen.elements[id] == nil {
          var attrs: [String: String] = ["enabled": node.isEnabled ? "true" : "false"]
          if node.isSelected { attrs["selected"] = "true" }
          if let value = node.value.map({ "\($0)" }), !value.isEmpty { attrs["value"] = value }
          snapshot.seen.elements[id] = TraceElement(
            tag: Self.typeName(node.elementType), path: path.isEmpty ? "/" : path,
            visible: !node.frame.isEmpty, text: node.label, attrs: attrs)
        }
      }
      let childPath = shared ? id : (path.isEmpty ? "" : "\(path)>\(Self.typeName(node.elementType))")
      for child in node.children { walk(child, childPath) }
    }
    walk(root, "")
    return snapshot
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
