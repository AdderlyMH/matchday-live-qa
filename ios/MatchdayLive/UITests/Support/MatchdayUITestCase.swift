import MatchdayTestKit
import XCTest

/// Everything one scenario test needs (android MatchdayRule): the stack and
/// net-switch clients, the step log, `start` to open a session, condition
/// waits on shared element ids, the app's test hooks, failure attachments,
/// and after every test the frame invariants (testhook-violations is 0).
/// No sleeps and no retries: every wait is on a condition, with a bound that
/// only limits a hang.
@MainActor
class MatchdayUITestCase: XCTestCase {
  let steps = StepLog()
  private let netLog = NetCallLog()
  private(set) lazy var stack = StackClient(liveSimUrl: Env.liveSimUrl, voteUrl: Env.voteUrl)
  private(set) lazy var net: NetSwitchClient = {
    // The log closure is @Sendable: it captures the two Sendable logs, never self.
    let callLog = self.netLog
    let stepLog = self.steps
    return NetSwitchClient(
      controlUrl: Env.netSwitchUrl,
      log: { call in
        callLog.add(call.render())
        stepLog.log("net-switch \(call.method) \(call.url.split(separator: "/").last ?? "")")
      })
  }()
  /// Lazy, not a stored default: XCUIApplication() is main-actor isolated, and a
  /// stored property's default runs in XCTestCase's nonisolated initializer.
  private(set) lazy var app = XCUIApplication()
  private var started = false
  private var attachedArtifacts = false
  /// The parity trace of this run, when it writes one (phase 7B).
  private(set) var tracer: ParityTracer?

  override func setUpWithError() throws {
    try super.setUpWithError()
    // A failed step ends the test: the next steps would only report its consequences.
    continueAfterFailure = false
  }

  override func tearDownWithError() throws {
    // While the app is still on screen: the frame invariants held for the whole test.
    // The parity trace first (attached even when the test failed: it shows where the versions parted).
    if let tracer {
      tracer.attach(tracer.finish(failed: (testRun?.failureCount ?? 0) > 0))
      self.tracer = nil
    }
    if started { assertNoViolations() }
    // Restore what a test may have changed, whatever happened.
    post(Hook.releaseVotes)
    _ = try? net.up()
    try super.tearDownWithError()
  }

  /// "Every test ends by asserting testhook-violations is zero" (ADR 0012).
  func assertNoViolations(file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(
      hookValue(Hook.violations), "0", "testhook-violations (frame invariants I1-I3)", file: file, line: line)
  }

  // MARK: session

  /// A running scenario: the run id, its arrival order and its virtual time.
  /// Explicitly @MainActor: a nested type does not inherit the isolation of
  /// the class around it, and advanceTo reads the test's main-actor `stack`.
  @MainActor
  final class Session {
    let run: Int
    let arrival: Arrival
    let member: String
    private var timeline: VirtualTimeline
    private unowned let test: MatchdayUITestCase

    init(test: MatchdayUITestCase, run: Int, arrival: Arrival, member: String, timeline: VirtualTimeline) {
      self.test = test
      self.run = run
      self.arrival = arrival
      self.member = member
      self.timeline = timeline
    }

    var now: Int { timeline.now }

    /// Advances live-sim to the step time [atMs] (absolute, t+N ms) in the
    /// session's arrival order, then waits until vote-service has applied
    /// what was emitted (wait-for-seq with min_run). Returns the emitted events.
    @discardableResult
    func advanceTo(_ atMs: Int) throws -> [Emitted] {
      test.tracer?.step("advance t+\(atMs)ms")
      let emitted = try test.stack.advance(ms: try timeline.deltaTo(atMs), arrival: arrival)
      test.tracer?.virtualNow = atMs
      let types = emitted.map(\.type).joined(separator: ", ")
      test.tracer?.describe("advance t+\(atMs)ms: \(types.isEmpty ? "nothing" : types)")
      if let last = emitted.last { try test.stack.waitForSeq(last.seq, minRun: run) }
      let what = emitted.map { "\($0.seq) \($0.type)" }.joined(separator: ", ")
      test.steps.log("advanced to t+\(atMs)ms: \(what.isEmpty ? "nothing emitted" : what)")
      return emitted
    }
  }

  /// Opens a session (android MatchdayRule.start): loads [scenario] in
  /// live-sim (a new run, so vote-service starts with no votes), waits until
  /// vote-service follows that run, optionally advances to [startAtMs] before
  /// the app opens (a member who joins late), then launches the app through
  /// the net-switch proxies with the test hooks on and waits until it is
  /// ready: app-root present, connection-banner gone, a real match period shown.
  @discardableResult
  func start(
    _ scenario: String,
    member: String = "member-a",
    arrival: Arrival = .asEmitted,
    startAtMs: Int = 0,
    overlay: Overlay = .v1,
    traced: Traced? = nil
  ) throws -> Session {
    steps.reset(
      "session \(scenario) member=\(member) arrival=\(arrival.rawValue) startAt=\(startAtMs) overlay=\(overlay.rawValue)"
    )
    try net.up()
    // overlay v2 (a parity run, test-plan/FORMAT.md) is set at load: no flag_change, the same seqs as the v1 run.
    let run = try stack.load(scenario, flags: overlay.flags)
    try stack.waitForSeq(0, minRun: run)
    steps.log("loaded \(scenario): run \(run), vote-service follows it")
    var timeline = VirtualTimeline()
    if startAtMs > 0 {
      let emitted = try stack.advance(ms: try timeline.deltaTo(startAtMs))
      if let last = emitted.last { try stack.waitForSeq(last.seq, minRun: run) }
    }
    app = XCUIApplication()
    app.launchArguments = [
      Hook.launchArgument, "-LIVE_URL", Env.appLiveUrl, "-VOTE_URL", Env.appVoteUrl, "-MEMBER", member,
    ]
    steps.timed("launch") { app.launch() }
    started = true
    if let traced {
      let tracer = ParityTracer(test: self, traced: traced, overlay: overlay, name: name)
      tracer.virtualNow = startAtMs
      tracer.step("launch")
      self.tracer = tracer
    }
    waitUntil("app ready (app-root, no banner, a match period)") {
      self.exists("app-root") && !self.exists("connection-banner")
        && Env.periods.contains(self.text("match-period") ?? "")
    }
    let drawn = overlay == .v2 ? "2" : "1"
    waitUntil("overlay v\(drawn) drawn", detail: hookValue(Hook.overlay)) { self.hookValue(Hook.overlay) == drawn }
    return Session(test: self, run: run, arrival: arrival, member: member, timeline: timeline)
  }

  // MARK: elements, by shared id

  /// Elements whose accessibility identifier is [id], and nothing else:
  /// matching(identifier:) and query subscripts also match labels (on the
  /// first CI run, "poll-dismiss" found testhook-focus, whose label it was).
  /// `ios:ui:check` (element-queries) keeps the other forms out.
  static func byIdentifier(_ id: String) -> NSPredicate { NSPredicate(format: "identifier == %@", id) }

  func query(_ id: String) -> XCUIElementQuery {
    app.descendants(matching: .any).matching(MatchdayUITestCase.byIdentifier(id))
  }

  func element(_ id: String) -> XCUIElement { query(id).firstMatch }

  func exists(_ id: String) -> Bool { element(id).exists }

  func count(_ id: String) -> Int { query(id).count }

  /// The element's text (a SwiftUI Text's or a button's label), or nil if it does not exist.
  func text(_ id: String) -> String? {
    let found = element(id)
    return found.exists ? found.label : nil
  }

  /// A hook element's data: its accessibilityValue ("" when the app reports none).
  func hookValue(_ id: String) -> String {
    let found = element(id)
    guard found.exists else { return "(no \(id) element: was the app launched with \(Hook.launchArgument)?)" }
    // The first CI run showed XCUITest reports the value (the label is now only the id).
    guard let value = found.value else { return "" }
    return "\(value)"
  }

  var hookVotes: HookVotes { HookVotes(json: hookValue(Hook.votes)) }
  var hookFrames: HookFrames { HookFrames(json: hookValue(Hook.frames)) }
  /// The shared id that holds the app's VoiceOver focus ("" for none).
  var focusedId: String { hookValue(Hook.focus) }

  /// The event ids of every feed row, top to bottom (newest first). The feed
  /// is not lazy, so every row exists without scrolling.
  func feedIds() -> [String] {
    let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'feed-item--'"))
    return rows.allElementsBoundByIndex.map { $0.identifier.replacingOccurrences(of: "feed-item--", with: "") }
  }

  /// "feed-item--<id> exists exactly once".
  func assertFeedItemOnce(_ eventId: String, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(count("feed-item--\(eventId)"), 1, "feed-item--\(eventId) exactly once", file: file, line: line)
  }

  // MARK: waits (conditions; the bound only limits a hang)

  /// Waits until [condition] holds, at most [timeout] seconds; fails the test (with [what] and
  /// [detail]) if it never does.
  func waitUntil(
    _ what: String,
    timeout: TimeInterval = Env.wait,
    detail: @autoclosure () -> String = "",
    file: StaticString = #filePath,
    line: UInt = #line,
    _ condition: @escaping () -> Bool
  ) {
    // Checked once first (ConditionWait): the predicate expectation evaluates
    // about once a second, so a condition that already holds would still cost
    // a second. Only if it does not hold yet does polling start, with the
    // same bound.
    let outcome = steps.timed("wait \(what)") {
      ConditionWait.run(bound: timeout, condition: condition) { bound in
        let predicate = NSPredicate { _, _ in condition() }
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: nil)
        return XCTWaiter().wait(for: [expectation], timeout: bound) == .completed
      }
    }
    if !outcome.held {
      XCTFail("\(what): not within \(Int(timeout)) s. \(detail())", file: file, line: line)
    }
  }

  func waitForText(_ id: String, _ expected: String, file: StaticString = #filePath, line: UInt = #line) {
    waitUntil(
      "\(id) = \(expected)", detail: "\(id) shows \(text(id).map { "\"\($0)\"" } ?? "nothing")", file: file, line: line
    ) {
      self.text(id) == expected
    }
  }

  func waitForExists(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
    waitUntil("\(id) present", file: file, line: line) { self.exists(id) }
  }

  func waitForGone(_ id: String, timeout: TimeInterval = Env.wait, file: StaticString = #filePath, line: UInt = #line) {
    waitUntil("\(id) gone", timeout: timeout, file: file, line: line) { !self.exists(id) }
  }

  /// Waits until the app's VoiceOver focus is on [id] (testhook-focus).
  func waitForFocus(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
    waitUntil("focus on \(id)", detail: "focus is on \"\(focusedId)\"", file: file, line: line) {
      self.focusedId == id
    }
  }

  func waitForFeedItem(_ eventId: String, file: StaticString = #filePath, line: UInt = #line) {
    waitUntil("feed has \(eventId)", detail: "feed: \(feedIds())", file: file, line: line) {
      self.exists("feed-item--\(eventId)")
    }
  }

  // MARK: hook controls (Darwin notifications to the app, TestHooksControl)

  /// Posts a Darwin notification the app's hooks listen to. Both processes
  /// run on the same simulator, so they share its notify center.
  func post(_ name: String) {
    CFNotificationCenterPostNotification(
      CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(name as CFString), nil, nil, true)
    steps.log("posted \(name)")
  }

  /// hold_vote_requests: the app's vote hook keeps the next vote requests before vote-service.
  func holdVotes() {
    post(Hook.holdVotes)
    waitUntil("the app holds vote requests", detail: hookValue(Hook.votes)) { self.hookVotes.holding }
  }

  /// release_vote_requests: the held requests go on to vote-service.
  func releaseVotes() {
    post(Hook.releaseVotes)
    waitUntil("the app released vote requests", detail: hookValue(Hook.votes)) { !self.hookVotes.holding }
  }

  /// Waits until the vote hook has recorded [count] vote requests.
  func waitForVoteRequests(_ count: Int, file: StaticString = #filePath, line: UInt = #line) {
    waitUntil("\(count) vote request(s) recorded", detail: hookValue(Hook.votes), file: file, line: line) {
      self.hookVotes.votes.count >= count
    }
  }

  // MARK: failure artifacts

  /// On the first failure, while the app is still on screen: a screenshot,
  /// the accessibility hierarchy, the hook values, the step log and the
  /// control calls, kept in the .xcresult (lifetime .keepAlways).
  override func record(_ issue: XCTIssue) {
    var issue = issue
    if !attachedArtifacts {
      attachedArtifacts = true
      for attachment in failureArtifacts() { issue.add(attachment) }
    }
    super.record(issue)
  }

  private func failureArtifacts() -> [XCTAttachment] {
    var list: [XCTAttachment] = []
    if app.state == .runningForeground {
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = "screenshot"
      list.append(shot)
      list.append(textAttachment("hierarchy.txt", app.debugDescription))
      let hooks = [Hook.violations, Hook.focus, Hook.votes, Hook.frames].map { "\($0): \(hookValue($0))" }
      list.append(textAttachment("hooks.txt", hooks.joined(separator: "\n")))
    } else {
      list.append(textAttachment("app-state.txt", "the app is not running in the foreground: \(app.state.rawValue)"))
    }
    list.append(textAttachment("steps.txt", steps.text))
    let calls = stack.calls().map { $0.render() } + netLog.all
    list.append(textAttachment("control-calls.txt", calls.joined(separator: "\n")))
    for attachment in list { attachment.lifetime = .keepAlways }
    return list
  }

  private func textAttachment(_ name: String, _ text: String) -> XCTAttachment {
    let attachment = XCTAttachment(string: text)
    attachment.name = name
    return attachment
  }
}

/// net-switch calls, for the failure artifacts.
final class NetCallLog: @unchecked Sendable {
  private let lock = NSLock()
  private var lines: [String] = []

  func add(_ line: String) { lock.withLock { lines.append(line) } }

  var all: [String] { lock.withLock { lines } }
}
