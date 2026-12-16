import Foundation
import MatchdayTestKit
import XCTest

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// MatchdayTestKit against the real stack: live-sim and vote-service from
/// `npm run compose:up` and net-switch from `npm run net-switch`, reached
/// from the swift container through host.docker.internal (`npm run
/// ios:test:net` sets the URLs). The UI tests use the same calls on the
/// macOS runner at 127.0.0.1. No sleeps: every wait is vote-service's own
/// wait-for-seq.
final class TestKitStackTests: XCTestCase {
  private var stack: StackClient!
  private var net: NetSwitchClient!

  override func setUpWithError() throws {
    try super.setUpWithError()
    let env = ProcessInfo.processInfo.environment
    guard let live = env["MATCHDAY_LIVE_URL"], let vote = env["MATCHDAY_VOTE_URL"],
      let control = env["MATCHDAY_NET_SWITCH_URL"]
    else {
      throw StackError(
        "MATCHDAY_LIVE_URL, MATCHDAY_VOTE_URL and MATCHDAY_NET_SWITCH_URL are not set: run with `npm run ios:test:net`")
    }
    stack = StackClient(liveSimUrl: live, voteUrl: vote)
    net = NetSwitchClient(controlUrl: control)
  }

  func test_R04_aLoadAdvancedInReverseArrivalKeepsSeqOrderAndVoteServiceFollowsTheRun() throws {
    let run = try stack.load("vote-003-poll-on-ad-break-end")
    XCTAssertGreaterThan(run, 0)
    XCTAssertEqual(try stack.waitForSeq(0, minRun: run), 0)
    var timeline = VirtualTimeline()
    let emitted = try stack.advance(ms: try timeline.deltaTo(0), arrival: .reversedWithinTick)
    XCTAssertEqual(emitted.map(\.type), ["ad_break_end", "poll_open"], "seq order never changes")
    XCTAssertEqual(emitted.map(\.seq), [1, 2])
    XCTAssertGreaterThanOrEqual(try stack.waitForSeq(2, minRun: run), 2)
    let poll = try stack.poll("poll-1")
    XCTAssertEqual(poll.state, "open")
    XCTAssertEqual(poll.total, 0)
    XCTAssertEqual(try stack.votes(), [], "a new run starts with no votes")
  }

  /// The injection is used up by a vote here: a pending one would fail another test's vote.
  func test_R03_failNextFailsTheNextVoteAndNothingIsStored() throws {
    let run = try stack.load("vote-003-poll-on-ad-break-end")
    try stack.waitForSeq(0, minRun: run)
    try stack.advance(ms: 0)
    try stack.waitForSeq(2, minRun: run)
    try stack.failNext(1, mode: .errorBeforeCommit)
    var vote = URLRequest(url: URL(string: "\(stack.voteUrl)/polls/poll-1/votes")!)
    vote.httpMethod = "POST"
    vote.setValue("application/json", forHTTPHeaderField: "content-type")
    vote.setValue("member-kit.poll-1.k1", forHTTPHeaderField: "Idempotency-Key")
    vote.httpBody = Data(#"{"member_id":"member-kit","option_id":"option-a"}"#.utf8)
    let answer = try Http.urlSession()(vote)
    XCTAssertEqual(answer.status, 503)
    XCTAssertTrue(String(decoding: answer.body, as: UTF8.self).contains("injected_failure"))
    XCTAssertEqual(try stack.votes(), [], "error_before_commit stores nothing")
  }

  func test_R06_controlCallsTheUiTestsUseAreAccepted() throws {
    let run = try stack.load("vote-003-poll-on-ad-break-end")
    try stack.waitForSeq(0, minRun: run)
    try stack.advance(ms: 0)
    try stack.waitForSeq(2, minRun: run)
    try stack.injectDuplicate("evt-0001")
    try stack.setFlag("polls.enabled", enabled: false)
    try stack.injectDisconnect()
    XCTAssertEqual(stack.calls().compactMap(\.status), Array(repeating: 200, count: stack.calls().count))
    // A wait that can never be met is vote-service's 504, thrown with the body.
    XCTAssertThrowsError(try stack.waitForSeq(99, minRun: run, timeoutMs: 1)) { error in
      XCTAssertTrue("\(error)".contains("HTTP 504"), "\(error)")
    }
  }

  func test_R03_netSwitchCutsAndRestoresBothProxies() throws {
    defer { _ = try? net.up() }
    XCTAssertEqual(try net.down().map { "\($0.name) \($0.up)" }, ["live-sim false", "vote-service false"])
    XCTAssertEqual(try net.state().map(\.up), [false, false])
    XCTAssertEqual(try net.up().map(\.up), [true, true])
  }
}
