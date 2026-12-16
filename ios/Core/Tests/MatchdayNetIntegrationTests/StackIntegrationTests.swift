import Foundation
import MatchdayCore
import MatchdayNet
import XCTest

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// MatchdayNet against the real Compose stack (live-sim and vote-service with
/// their control APIs on). Run with `npm run ios:test:net` after
/// `npm run compose:up`: it runs these tests in the swift image and points
/// them at the host through host.docker.internal. Not in CI yet (ADR 0011).
///
/// They never sleep: every step waits on the stack's answer, vote-service's
/// wait-for-seq, or an XCTest expectation for a socket event.
final class StackIntegrationTests: XCTestCase {
  private let core = DispatchQueue(label: "org.matchday.integration.core")
  private var stack: Stack!

  override func setUpWithError() throws {
    try super.setUpWithError()
    stack = try Stack.fromEnvironment()
  }

  private func http() -> URLSessionHttpTransport {
    URLSessionHttpTransport(session: makeSession(), thread: QueueThread(core))
  }

  private func api(member: String) -> MatchApi {
    MatchApi(settings: MatchSettings(member: member, liveUrl: stack.liveUrl, voteUrl: stack.voteUrl), http: http())
  }

  /// Calls a callback API from the core queue and waits for its answer.
  private func call<T>(_ start: @escaping (@escaping (Result<T, any Error>) -> Void) -> Void) throws -> T {
    let done = expectation(description: "answer")
    let box = Box<Result<T, any Error>>()
    let begin = CoreBound(start)
    core.async {
      begin.value { result in
        box.value = result
        done.fulfill()
      }
    }
    wait(for: [done], timeout: 15)
    return try XCTUnwrap(box.value).get()
  }

  /// The VOTE-003 moment: the ad break ends and poll-1 opens; vote-service has applied both.
  private func openPoll() throws -> Int {
    let run = try stack.load("vote-003-poll-on-ad-break-end")
    try stack.waitForVoteService(seq: 0, run: run)
    try stack.advance(ms: 0)
    try stack.waitForVoteService(seq: 2, run: run)
    return run
  }

  private func vote(_ api: MatchApi, option: String, key: String, member: String) throws -> VoteResponse {
    let request = VoteRequest(pollId: "poll-1", memberId: member, optionId: option, idempotencyKey: key)
    return try call { api.send(request, completion: $0) }
  }

  // MARK: HTTP (runs on Linux)

  func test_R01_getPollsAndGetTimeReadTheLoadedScenarioThroughUrlSession() throws {
    _ = try stack.load("vote-003-poll-on-ad-break-end")
    let api = api(member: "member-net")
    let polls = try call { api.getPolls(completion: $0) }
    XCTAssertEqual(polls.map(\.id), ["poll-1"])
    XCTAssertEqual(polls.first?.options.map(\.id), ["option-a", "option-b", "option-c"])
    let time = try call { api.getTime(completion: $0) }
    XCTAssertEqual(time.mode, "manual")
  }

  func test_R03_aVoteRetriedWithTheSameIdempotencyKeyIsReplayedAndCountedOnce() throws {
    _ = try openPoll()
    let member = Stack.uniqueMember()
    let key = "\(member).poll-1.replay"
    let api = api(member: member)
    let first = try vote(api, option: "option-b", key: key, member: member)
    XCTAssertEqual(first.status, 201, first.body ?? "")
    let retry = try vote(api, option: "option-b", key: key, member: member)
    XCTAssertEqual(retry.status, 200, "the retry is the idempotent replay")
    XCTAssertEqual(retry.body, first.body, "a replay answers with the first response's body")
    // The core's HttpResponse has no headers; vote-service's replay header, read directly:
    XCTAssertEqual(try stack.replayHeader(member: member, key: key), "true")
    let votes = try stack.votes(member: member)
    XCTAssertEqual(votes.count, 1)
    XCTAssertEqual(votes.first?["idempotency_key"] as? String, key)
  }

  func test_R03_aSecondVoteWithANewKeyIs409AlreadyVotedWithTheFirstOption() throws {
    _ = try openPoll()
    let member = Stack.uniqueMember()
    let api = api(member: member)
    XCTAssertEqual(try vote(api, option: "option-a", key: "\(member).k1", member: member).status, 201)
    let second = try vote(api, option: "option-c", key: "\(member).k2", member: member)
    XCTAssertEqual(second.status, 409)
    XCTAssertEqual(parseErrorBody(second.body)?.error, "already_voted")
    XCTAssertEqual(parseErrorBody(second.body)?.optionId, "option-a")
  }

  // MARK: WebSockets

  /// Opens a live-sim socket through MatchdayNet and records what it reports.
  private func openLive(query: String = "") -> (socket: any ClientSocket, events: LiveEvents) {
    let events = LiveEvents()
    let transport = URLSessionLiveTransport(session: makeSession(), thread: QueueThread(core))
    let url = toWebSocketUrl(stack.liveUrl, "/live") + query
    let socket = core.sync {
      transport.open(
        url: url,
        listener: SocketListener(
          onMessage: { text in events.add(message: text) },
          onClosed: { code in events.add(close: code) }
        )
      )
    }
    return (socket, events)
  }

  #if canImport(FoundationNetworking)
    /// Linux: the swift image's libcurl is built without WebSocket support, so
    /// URLSessionWebSocketTask cannot connect at all. The adapter must still
    /// report it as an abnormal close (1006) so the core backs off and retries.
    /// The feed itself is proven only on Apple platforms (the tests below).
    func test_R03_onLinuxTheLiveSocketCannotConnectAndIsReportedAs1006() throws {
      _ = try stack.load("vote-003-poll-on-ad-break-end")
      let (_, events) = openLive()
      XCTAssertEqual(events.waitForClose(self), 1006)
      XCTAssertEqual(events.messages, [])
    }
  #else
    func test_R02_theLiveFeedConnectsWithASnapshotAndReceivesEventsInSeqOrder() throws {
      let run = try stack.load("vote-003-poll-on-ad-break-end")
      let (socket, events) = openLive()
      events.waitForMessages(self, count: 1)
      XCTAssertEqual(snapshotRun(events.messages[0]), run)
      try stack.advance(ms: 0)
      events.waitForMessages(self, count: 3)
      XCTAssertEqual(events.messages.dropFirst().compactMap(eventSeq), [1, 2])
      core.sync { socket.close() }
    }

    func test_R03_aReconnectWithSinceAndRunIsResumedWithOnlyTheMissedEvents() throws {
      let run = try stack.load("vote-003-poll-on-ad-break-end")
      try stack.advance(ms: 0)  // seq 1 and 2 emitted
      let (socket, events) = openLive(query: "?since=1&run=\(run)")
      events.waitForMessages(self, count: 2)
      XCTAssertTrue(events.messages[0].contains(#""type":"resumed""#), events.messages[0])
      XCTAssertEqual(eventSeq(events.messages[1]), 2)
      core.sync { socket.close() }
    }

    func test_R03_aDroppedConnectionIsReportedAs1006() throws {
      _ = try stack.load("vote-003-poll-on-ad-break-end")
      let (_, events) = openLive()
      events.waitForMessages(self, count: 1)
      try stack.injectDisconnect()
      XCTAssertEqual(events.waitForClose(self), 1006)
    }

    func test_R02_loadingAScenarioClosesTheSocketWith4001() throws {
      _ = try stack.load("vote-003-poll-on-ad-break-end")
      let (_, events) = openLive()
      events.waitForMessages(self, count: 1)
      _ = try stack.load("vote-003-poll-on-ad-break-end")
      XCTAssertEqual(events.waitForClose(self), 4001)
    }
  #endif
}

// MARK: helpers

private final class Box<Value>: @unchecked Sendable {
  var value: Value?
}

/// What a socket reported. Written on the core queue; read under the lock.
private final class LiveEvents: @unchecked Sendable {
  private let lock = NSLock()
  private var received: [String] = []
  private var closes: [Int] = []
  private var waiters: [(check: () -> Bool, done: XCTestExpectation)] = []

  var messages: [String] { lock.withLock { received } }

  func add(message: String) {
    lock.withLock { received.append(message) }
    notify()
  }

  func add(close code: Int) {
    lock.withLock { closes.append(code) }
    notify()
  }

  private func notify() {
    let due: [XCTestExpectation] = lock.withLock {
      let ready = waiters.filter { $0.check() }
      waiters.removeAll { $0.check() }
      return ready.map(\.done)
    }
    for expectation in due { expectation.fulfill() }
  }

  private func waitUntil(_ test: XCTestCase, _ what: String, _ check: @escaping () -> Bool) {
    let done = test.expectation(description: what)
    let already: Bool = lock.withLock {
      if check() { return true }
      waiters.append((check, done))
      return false
    }
    if already { done.fulfill() }
    test.wait(for: [done], timeout: 15)
  }

  func waitForMessages(_ test: XCTestCase, count: Int) {
    waitUntil(test, "\(count) messages") { self.received.count >= count }
  }

  func waitForClose(_ test: XCTestCase) -> Int? {
    waitUntil(test, "a close") { !self.closes.isEmpty }
    return lock.withLock { closes.first }
  }
}

private func json(_ text: String) -> [String: Any]? {
  (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
}

private func eventSeq(_ text: String) -> Int? {
  (json(text)?["event"] as? [String: Any])?["seq"] as? Int
}

private func snapshotRun(_ text: String) -> Int? {
  (json(text)?["snapshot"] as? [String: Any])?["run"] as? Int
}

/// The control APIs of the stack, called with plain URLSession (test setup, not the code under test).
private struct Stack {
  let liveUrl: String
  let voteUrl: String

  static func fromEnvironment() throws -> Stack {
    let env = ProcessInfo.processInfo.environment
    guard let live = env["MATCHDAY_LIVE_URL"], let vote = env["MATCHDAY_VOTE_URL"] else {
      throw TransportError(
        "MATCHDAY_LIVE_URL and MATCHDAY_VOTE_URL are not set: run these tests with `npm run ios:test:net` "
          + "against `npm run compose:up`"
      )
    }
    return Stack(liveUrl: live, voteUrl: vote)
  }

  static func uniqueMember() -> String {
    var bytes = [UInt8](repeating: 0, count: 4)
    systemRandomBytes(&bytes)
    return "member-net-" + bytes.map { String($0, radix: 16) }.joined()
  }

  /// Sends one request and returns status, headers and the JSON body.
  @discardableResult
  private func send(
    _ method: String,
    _ url: String,
    body: [String: Any]? = nil,
    headers: [String: String] = [:]
  ) throws -> (status: Int, headers: [AnyHashable: Any], json: [String: Any]) {
    var request = URLRequest(url: try XCTUnwrap(URL(string: url)))
    request.httpMethod = method
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let done = DispatchSemaphore(value: 0)
    let box = Box<(Data?, URLResponse?, (any Error)?)>()
    URLSession.shared.dataTask(with: request) { data, response, error in
      box.value = (data, response, error)
      done.signal()
    }.resume()
    // A bounded wait for the stack's answer on a URLSession queue, not a sleep.
    XCTAssertEqual(done.wait(timeout: .now() + 15), .success, "\(method) \(url): no answer")
    let (data, response, error) = try XCTUnwrap(box.value)
    if let error { throw error }
    let http = try XCTUnwrap(response as? HTTPURLResponse)
    let object = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:]
    return (http.statusCode, http.allHeaderFields, object)
  }

  /// Loads a live-sim scenario and returns its new run id.
  func load(_ scenario: String) throws -> Int {
    let answer = try send("POST", "\(liveUrl)/control/load", body: ["scenario": scenario])
    XCTAssertEqual(answer.status, 200)
    return try XCTUnwrap((answer.json["snapshot"] as? [String: Any])?["run"] as? Int)
  }

  func advance(ms: Int) throws {
    XCTAssertEqual(try send("POST", "\(liveUrl)/control/advance", body: ["ms": ms]).status, 200)
  }

  func injectDisconnect() throws {
    XCTAssertEqual(try send("POST", "\(liveUrl)/control/inject/disconnect").status, 200)
  }

  /// vote-service's own wait on a condition: it has applied seq of that run.
  func waitForVoteService(seq: Int, run: Int) throws {
    let answer = try send("POST", "\(voteUrl)/control/wait-for-seq", body: ["seq": seq, "min_run": run])
    XCTAssertEqual(answer.status, 200, "vote-service did not reach seq \(seq) of run \(run)")
  }

  func votes(member: String) throws -> [[String: Any]] {
    let all = try send("GET", "\(voteUrl)/control/votes").json["votes"] as? [[String: Any]] ?? []
    return all.filter { $0["member_id"] as? String == member }
  }

  /// Sends the same vote again (same key) and returns its Idempotent-Replay header.
  func replayHeader(member: String, key: String) throws -> String? {
    let answer = try send(
      "POST",
      "\(voteUrl)/polls/poll-1/votes",
      body: ["member_id": member, "option_id": "option-b"],
      headers: ["Idempotency-Key": key]
    )
    XCTAssertEqual(answer.status, 200)
    let header = answer.headers.first { ($0.key as? String)?.lowercased() == "idempotent-replay" }
    return header?.value as? String
  }
}
