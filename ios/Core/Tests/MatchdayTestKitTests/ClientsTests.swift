import Foundation
import MatchdayTestKit
import XCTest

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The control clients against a fake sender: what they send (method, URL,
/// JSON body), how they read answers, and what they log. The real stack is
/// in MatchdayTestKitIntegrationTests (`npm run ios:test:net`).
final class ClientsTests: XCTestCase {
  private let sim = "http://127.0.0.1:4000"
  private let vote = "http://127.0.0.1:4100"

  func test_loadSendsTheScenarioAndReturnsTheNewRun() throws {
    let fake = FakeSend(answers: [(200, #"{"snapshot":{"run":7,"seq":0}}"#)])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertEqual(try stack.load("vote-003-poll-on-ad-break-end"), 7)
    XCTAssertEqual(
      fake.requests,
      [Sent("POST", "\(sim)/control/load", #"{"scenario":"vote-003-poll-on-ad-break-end"}"#)]
    )
    XCTAssertEqual(fake.contentTypes, ["application/json"])
  }

  /// live-sim's run ids are wall-clock ms (docs/adr/0014): 13 digits, beyond 32 bits.
  func test_R02_loadReturnsAWallClockRunIdExactly() throws {
    let fake = FakeSend(answers: [(200, #"{"snapshot":{"run":1797000005000,"last_seq":0}}"#)])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertEqual(try stack.load("vote-003-poll-on-ad-break-end"), 1_797_000_005_000)
  }

  func test_advanceSendsTheDeltaAndArrivalAndReturnsWhatWasEmitted() throws {
    let fake = FakeSend(answers: [
      (
        200,
        #"{"emitted":[{"id":"evt-0001","seq":1,"type":"ad_break_end"},{"id":"evt-0002","seq":2,"type":"poll_open"}]}"#
      )
    ])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertEqual(
      try stack.advance(ms: 0, arrival: .reversedWithinTick),
      [Emitted(id: "evt-0001", seq: 1, type: "ad_break_end"), Emitted(id: "evt-0002", seq: 2, type: "poll_open")]
    )
    XCTAssertEqual(
      fake.requests, [Sent("POST", "\(sim)/control/advance", #"{"arrival":"reversed_within_tick","ms":0}"#)])
  }

  func test_waitForSeqPassesMinRunAndTheServerSideBound() throws {
    let fake = FakeSend(answers: [(200, #"{"applied_seq":2,"run":7}"#)])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertEqual(try stack.waitForSeq(2, minRun: 7), 2)
    XCTAssertEqual(
      fake.requests, [Sent("POST", "\(vote)/control/wait-for-seq", #"{"min_run":7,"seq":2,"timeout_ms":10000}"#)])
  }

  func test_injectionsFlagsAndFailures() throws {
    let fake = FakeSend(answers: Array(repeating: (200, "{}"), count: 4))
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    try stack.injectDisconnect()
    try stack.injectDuplicate("evt-0002")
    try stack.setFlag("polls.enabled", enabled: false)
    try stack.failNext(1, mode: .dropResponseAfterCommit)
    XCTAssertEqual(
      fake.requests,
      [
        Sent("POST", "\(sim)/control/inject/disconnect", nil),
        Sent("POST", "\(sim)/control/inject/duplicate", #"{"event_id":"evt-0002"}"#),
        Sent("PUT", "\(sim)/control/flags/polls.enabled", #"{"enabled":false}"#),
        Sent("POST", "\(vote)/control/fail-next", #"{"count":1,"mode":"drop_response_after_commit"}"#),
      ]
    )
  }

  func test_votesAndPollTotalsAreRead() throws {
    let fake = FakeSend(answers: [
      (
        200,
        #"{"votes":[{"vote_id":"v1","idempotency_key":"k1","poll_id":"poll-1","member_id":"member-a","option_id":"option-b","accepted_at_seq":2},"#
          + #"{"vote_id":"v2","idempotency_key":"k2","poll_id":"poll-1","member_id":"member-b","option_id":"option-a"}]}"#
      ),
      (200, #"{"votes":[]}"#),
      (200, #"{"poll_id":"poll-1","state":"closed","counts":{"option-a":0,"option-b":1},"total":1}"#),
    ])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertEqual(
      try stack.votes(from: "member-a"),
      [Vote(voteId: "v1", idempotencyKey: "k1", pollId: "poll-1", memberId: "member-a", optionId: "option-b")]
    )
    XCTAssertEqual(try stack.votes(), [])
    XCTAssertEqual(
      try stack.poll("poll-1"), PollTotals(state: "closed", counts: ["option-a": 0, "option-b": 1], total: 1))
  }

  func test_aNon2xxAnswerThrowsWithTheBodyAndIsLogged() {
    let fake = FakeSend(answers: [(504, #"{"error":"timeout","applied_seq":1,"run":7}"#)])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertThrowsError(try stack.waitForSeq(5, minRun: 7)) { error in
      XCTAssertEqual(
        "\(error)",
        #"POST http://127.0.0.1:4100/control/wait-for-seq: HTTP 504 {"error":"timeout","applied_seq":1,"run":7}"#)
    }
    XCTAssertEqual(stack.calls().map(\.status), [504])
    XCTAssertEqual(
      stack.calls().first?.render(),
      #"POST http://127.0.0.1:4100/control/wait-for-seq {"min_run":7,"seq":5,"timeout_ms":10000} -> 504 {"error":"timeout","applied_seq":1,"run":7}"#
    )
  }

  func test_noAnswerThrowsAndIsLoggedWithoutAStatus() {
    let fake = FakeSend(answers: [])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertThrowsError(try stack.injectDisconnect())
    XCTAssertEqual(stack.calls().first?.status, nil)
    XCTAssertEqual(stack.calls().first?.render(), "POST \(sim)/control/inject/disconnect -> - no answer queued")
  }

  func test_anAnswerItCannotReadThrowsNamingTheField() {
    let fake = FakeSend(answers: [(200, #"{"snapshot":{}}"#), (200, "not json"), (200, #"{"emitted":"x"}"#)])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertThrowsError(try stack.load("x")) { XCTAssertEqual("\($0)", #"load.snapshot: no integer "run""#) }
    XCTAssertThrowsError(try stack.load("x")) { XCTAssertEqual("\($0)", "load: not a JSON object: not json") }
    XCTAssertThrowsError(try stack.advance(ms: 1)) { XCTAssertEqual("\($0)", #"advance: no array "emitted""#) }
  }

  func test_theCallLogKeepsTheLast50() throws {
    let fake = FakeSend(answers: Array(repeating: (200, "{}"), count: 60))
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    for i in 0..<60 { try stack.injectDuplicate("evt-\(i)") }
    XCTAssertEqual(stack.calls().count, StackClient.callLogSize)
    XCTAssertEqual(stack.calls().first?.body, #"{"event_id":"evt-10"}"#)
    XCTAssertEqual(stack.calls().last?.body, #"{"event_id":"evt-59"}"#)
  }

  func test_aLongAnswerIsCutInTheLog() throws {
    let long = #"{"x":""# + String(repeating: "a", count: 3000) + #""}"#
    let fake = FakeSend(answers: [(200, long)])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    try stack.injectDisconnect()
    XCTAssertEqual(stack.calls().first?.response.count, 2001)
    XCTAssertEqual(stack.calls().first?.response.hasSuffix("…"), true)
  }

  func test_aBadUrlThrows() {
    let stack = StackClient(liveSimUrl: "http://bad host", voteUrl: vote, send: FakeSend(answers: []).send)
    XCTAssertThrowsError(try stack.injectDisconnect()) {
      XCTAssertEqual("\($0)", "not a URL: http://bad host/control/inject/disconnect")
    }
  }

  func test_netSwitchDownUpAndStateAreReadAndLogged() throws {
    let state =
      #"[{"name":"live-sim","up":false,"open":0,"accepted":3,"refused":1},"#
      + #"{"name":"vote-service","up":false,"open":0,"accepted":2,"refused":0}]"#
    let fake = FakeSend(answers: [
      (200, state), (200, state.replacingOccurrences(of: "false", with: "true")), (200, state),
    ])
    let logged = Logged()
    let net = NetSwitchClient(controlUrl: "http://127.0.0.1:5900", send: fake.send) { logged.add($0) }
    XCTAssertEqual(
      try net.down(),
      [
        ProxyState(name: "live-sim", up: false, open: 0, accepted: 3, refused: 1),
        ProxyState(name: "vote-service", up: false, open: 0, accepted: 2, refused: 0),
      ]
    )
    XCTAssertEqual(try net.up().map(\.up), [true, true])
    XCTAssertEqual(try net.state().count, 2)
    XCTAssertEqual(
      fake.requests.map { "\($0.method) \($0.url)" },
      ["POST http://127.0.0.1:5900/down", "POST http://127.0.0.1:5900/up", "GET http://127.0.0.1:5900/state"]
    )
    XCTAssertEqual(logged.calls.map(\.status), [200, 200, 200])
  }

  func test_netSwitchStateThatIsNotAnArrayThrows() {
    let net = NetSwitchClient(controlUrl: "http://127.0.0.1:5900", send: FakeSend(answers: [(200, "{}")]).send)
    XCTAssertThrowsError(try net.state()) {
      XCTAssertEqual("\($0)", "net-switch /state: not a JSON array of objects: {}")
    }
  }

  func test_theTimelineGivesDeltasAndNeverGoesBack() throws {
    var timeline = VirtualTimeline()
    XCTAssertEqual(try timeline.deltaTo(0), 0)
    XCTAssertEqual(try timeline.deltaTo(2000), 2000)
    XCTAssertEqual(try timeline.deltaTo(2100), 100)
    XCTAssertEqual(timeline.now, 2100)
    XCTAssertThrowsError(try timeline.deltaTo(2000)) {
      XCTAssertEqual("\($0)", "cannot advance to t+2000ms: the virtual clock is already at t+2100ms")
    }
    var late = VirtualTimeline(startMs: 2_730_000)
    XCTAssertEqual(try late.deltaTo(2_760_000), 30_000)
  }

  func test_theStepLogTimesStepsFromTheSessionStart() {
    let clock = FakeClock()
    let printed = Logged()
    let steps = StepLog(clock: { clock.now }, print: { printed.addLine($0) })
    clock.now = 10
    steps.reset("session vote-003")
    clock.now = 10.25
    steps.log("loaded")
    let value = steps.timed("wait poll-panel") { () -> Int in
      clock.now = 11.5
      return 4
    }
    XCTAssertEqual(value, 4)
    XCTAssertEqual(steps.text, "+0ms ---- session vote-003\n+250ms loaded\n+1500ms wait poll-panel (1250 ms)")
    XCTAssertEqual(printed.lines.first, "MatchdayE2E +0ms ---- session vote-003")
  }

  func test_theRealSenderReportsNoServerAsAnError() {
    // Port 9 (discard) is closed on the test machine: the real URLSession sender fails fast.
    let stack = StackClient(liveSimUrl: "http://127.0.0.1:9", voteUrl: vote, send: Http.urlSession(timeoutSeconds: 5))
    XCTAssertThrowsError(try stack.injectDisconnect()) { error in
      XCTAssertTrue("\(error)".contains("network error"), "\(error)")
    }
  }
}

// MARK: fakes

struct Sent: Equatable {
  let method: String
  let url: String
  let body: String?

  init(_ method: String, _ url: String, _ body: String?) {
    self.method = method
    self.url = url
    self.body = body
  }
}

/// Answers each request with the next queued answer, records what was sent.
final class FakeSend: @unchecked Sendable {
  private let lock = NSLock()
  private var answers: [(Int, String)]
  private var sent: [Sent] = []
  private var types: [String] = []

  init(answers: [(Int, String)]) { self.answers = answers }

  var requests: [Sent] { lock.withLock { sent } }
  var contentTypes: [String] { lock.withLock { types } }

  var send: HttpSend {
    { request in
      try self.lock.withLock {
        self.sent.append(
          Sent(
            request.httpMethod ?? "GET",
            request.url?.absoluteString ?? "",
            request.httpBody.map { String(decoding: $0, as: UTF8.self) }
          ))
        if let type = request.value(forHTTPHeaderField: "content-type") { self.types.append(type) }
        guard !self.answers.isEmpty else { throw StackError("no answer queued") }
        let (status, body) = self.answers.removeFirst()
        return (status, Data(body.utf8))
      }
    }
  }
}

final class Logged: @unchecked Sendable {
  private let lock = NSLock()
  private var list: [ControlCall] = []
  private var printed: [String] = []

  func add(_ call: ControlCall) { lock.withLock { list.append(call) } }
  func addLine(_ line: String) { lock.withLock { printed.append(line) } }
  var calls: [ControlCall] { lock.withLock { list } }
  var lines: [String] { lock.withLock { printed } }
}

final class FakeClock: @unchecked Sendable {
  private let lock = NSLock()
  private var value = 0.0

  var now: Double {
    get { lock.withLock { value } }
    set { lock.withLock { value = newValue } }
  }
}
