#if DEBUG
  import Foundation
  import XCTest

  @testable import MatchdayLive

  #if canImport(FoundationNetworking)
    import FoundationNetworking
  #endif

  /// The debug-only vote-request hook for phase 4C (ADR 0011): a URLProtocol in
  /// the app's URLSession that records every vote request with its
  /// Idempotency-Key and can hold vote requests until they are released, so a
  /// test can order "close, then vote" exactly (VOTE-004, R-13). Here the
  /// network behind it is a fake forwarder; nothing leaves the process.
  final class VoteHookTests: XCTestCase {
    private var hook: VoteHook { VoteHook.shared }
    private let forwarded = Counter()
    /// What the forwarding target (vote-service, in the app) was sent.
    private let sent = SentRequests()

    override func setUp() {
      super.setUp()
      let forwarded = self.forwarded
      let sent = self.sent
      hook.reset { request, deliver in
        forwarded.increment()
        sent.append(request)
        let url = request.url ?? URL(fileURLWithPath: "/")
        let response = HTTPURLResponse(url: url, statusCode: 201, httpVersion: "HTTP/1.1", headerFields: nil)
        deliver(.success((response!, Data(#"{"vote_id":"v1"}"#.utf8))))
      }
    }

    override func tearDown() {
      hook.reset()
      super.tearDown()
    }

    /// A real URLSession whose only protocol is the hook: every request in
    /// these tests is a vote, and nothing can reach a real network.
    private func session() -> URLSession {
      let config = URLSessionConfiguration.ephemeral
      config.protocolClasses = [VoteRequestInterceptor.self]
      return URLSession(configuration: config)
    }

    private let voteBody = #"{"member_id":"member-a","option_id":"option-b"}"#

    private func voteRequest(key: String) -> URLRequest {
      var request = URLRequest(url: URL(string: "http://127.0.0.1:5100/polls/poll-1/votes")!)
      request.httpMethod = "POST"
      request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = Data(voteBody.utf8)
      return request
    }

    /// Sends [request] and returns an expectation fulfilled with its answer's status.
    private func send(_ request: URLRequest, _ session: URLSession, into status: StatusBox) -> XCTestExpectation {
      let answered = expectation(description: "answered")
      session.dataTask(with: request) { _, response, _ in
        status.value = (response as? HTTPURLResponse)?.statusCode
        answered.fulfill()
      }.resume()
      return answered
    }

    func test_onlyVoteRequestsAreIntercepted() {
      XCTAssertTrue(VoteRequestInterceptor.canInit(with: voteRequest(key: "k")))
      var get = voteRequest(key: "k")
      get.httpMethod = "GET"
      XCTAssertFalse(VoteRequestInterceptor.canInit(with: get))
      XCTAssertFalse(VoteRequestInterceptor.canInit(with: URLRequest(url: URL(string: "http://127.0.0.1:5000/polls")!)))
      XCTAssertFalse(isVoteRequest(URLRequest(url: URL(string: "http://x/polls/a/b/votes")!), method: "POST"))
      XCTAssertTrue(isVoteRequest(URLRequest(url: URL(string: "http://x/polls/poll%201/votes")!), method: "POST"))
    }

    func test_R03_everyVoteRequestIsRecordedWithItsIdempotencyKeyAndBodyAndForwarded() {
      let status = StatusBox()
      wait(for: [send(voteRequest(key: "member-a.poll-1.k1"), session(), into: status)], timeout: 10)
      XCTAssertEqual(status.value, 201)
      XCTAssertEqual(hook.votes.map(\.idempotencyKey), ["member-a.poll-1.k1"])
      assertRecordedBody()
      XCTAssertEqual(hook.votes.first?.url, "http://127.0.0.1:5100/polls/poll-1/votes")
      XCTAssertEqual(forwarded.value, 1)
    }

    /// The forwarded copy is what vote-service gets in the app: it must carry
    /// the same bytes as httpBody and no stream (the stream was read once, by
    /// the hook; a second reader would get nothing).
    /// On failure, prints what the hook saw (httpBody, httpBodyStream, bytes
    /// read, stream status), so a CI log alone tells why.
    private func assertRecordedBody(file: StaticString = #filePath, line: UInt = #line) {
      let vote = hook.votes.first
      XCTAssertEqual(
        vote?.body, voteBody, "the hook saw: \(vote?.bodyTrace ?? "no vote recorded")", file: file, line: line)
    }

    private func assertForwardedBody(file: StaticString = #filePath, line: UInt = #line) {
      XCTAssertEqual(sent.requests.count, 1, file: file, line: line)
      let request = sent.requests.first
      XCTAssertEqual(
        request?.httpBody.map { String(decoding: $0, as: UTF8.self) }, voteBody,
        "the request sent on to vote-service has lost its body", file: file, line: line)
      XCTAssertNil(request?.httpBodyStream, file: file, line: line)
    }

    func test_R03_aBodySentAsHttpBodyIsRecordedAndForwardedWithTheSameBytes() {
      let status = StatusBox()
      wait(for: [send(voteRequest(key: "k-body"), session(), into: status)], timeout: 10)
      XCTAssertEqual(status.value, 201)
      assertRecordedBody()
      assertForwardedBody()
    }

    func test_R03_aBodySentAsAStreamIsRecordedAndForwardedWithTheSameBytes() {
      var request = voteRequest(key: "k-stream")
      request.httpBody = nil
      request.httpBodyStream = InputStream(data: Data(voteBody.utf8))
      let status = StatusBox()
      wait(for: [send(request, session(), into: status)], timeout: 10)
      XCTAssertEqual(status.value, 201)
      assertRecordedBody()
      assertForwardedBody()
    }

    func test_R13_whileHoldingAVoteIsNotForwardedUntilReleasedThenItIsAnsweredOnce() {
      hook.hold()
      let recorded = expectation(description: "vote reached the hook")
      hook.onRecord = { _ in recorded.fulfill() }
      let status = StatusBox()
      let answered = send(voteRequest(key: "k-held"), session(), into: status)
      wait(for: [recorded], timeout: 10)
      XCTAssertEqual(hook.heldCount, 1)
      XCTAssertEqual(forwarded.value, 0, "a held vote has not reached vote-service")
      XCTAssertNil(status.value)
      hook.release()
      wait(for: [answered], timeout: 10)
      XCTAssertEqual(status.value, 201)
      XCTAssertEqual(forwarded.value, 1)
      XCTAssertEqual(hook.heldCount, 0)
    }

    func test_releaseAlsoStopsHoldingSoLaterVotesGoStraightThrough() {
      hook.hold()
      hook.release()
      let status = StatusBox()
      wait(for: [send(voteRequest(key: "k-after"), session(), into: status)], timeout: 10)
      XCTAssertEqual(status.value, 201)
    }

    func test_aForwardingFailureReachesTheAppAsANetworkError() {
      hook.reset { _, deliver in deliver(.failure(URLError(.networkConnectionLost))) }
      let failed = expectation(description: "failed")
      let box = StatusBox()
      session().dataTask(with: voteRequest(key: "k-fail")) { _, response, error in
        box.value = error == nil ? (response as? HTTPURLResponse)?.statusCode : -1
        failed.fulfill()
      }.resume()
      wait(for: [failed], timeout: 10)
      XCTAssertEqual(box.value, -1)
    }

    func test_theBodyIsReadFromAStreamWhenURLSessionHasTurnedItIntoOne() {
      var request = voteRequest(key: "k")
      let body = request.httpBody!
      request.httpBody = nil
      request.httpBodyStream = InputStream(data: body)
      let read = readBody(request)
      XCTAssertEqual(read.data, body, read.trace)
      XCTAssertNil(read.failure)
      XCTAssertTrue(read.trace.contains("bytesRead=\(body.count)"), read.trace)
      XCTAssertNil(readBody(URLRequest(url: URL(string: "http://x/")!)).data)
    }

    func test_anHttpBodyIsUsedAsItIsWithoutTouchingAStream() {
      let read = readBody(voteRequest(key: "k"))
      XCTAssertEqual(read.data, Data(voteBody.utf8))
      XCTAssertEqual(read.trace, "httpBody=\(voteBody.utf8.count) bytes, httpBodyStream=nil")
    }

    func test_aZeroLengthStreamIsAnEmptyBodyNotAMissingOne() {
      var request = voteRequest(key: "k")
      request.httpBodyStream = InputStream(data: Data())
      let read = readBody(request)
      XCTAssertEqual(read.data, Data(), read.trace)
      XCTAssertNil(read.failure)
      XCTAssertTrue(read.trace.contains("bytesRead=0"), read.trace)
    }

    func test_aStreamThatCannotBeReadIsAFailureNotABody() {
      var request = voteRequest(key: "k")
      let missing = URL(fileURLWithPath: "/nonexistent-\(UUID().uuidString)/body.json")
      request.httpBodyStream = InputStream(url: missing)
      let read = readBody(request)
      XCTAssertNil(read.data, read.trace)
      XCTAssertNotNil(read.failure, read.trace)
      XCTAssertTrue(read.trace.contains("error"), read.trace)
    }

    /// The phase 4B bug, without URLSession: setting httpBodyStream (even to
    /// nil) clears httpBody, so the order in `forwardable` is the fix.
    func test_theForwardedRequestCarriesTheBodyAndNoStream() {
      var request = voteRequest(key: "k")
      request.httpBodyStream = InputStream(data: Data(voteBody.utf8))
      let outgoing = forwardable(request, body: Data(voteBody.utf8))
      XCTAssertEqual(outgoing.httpBody, Data(voteBody.utf8))
      XCTAssertNil(outgoing.httpBodyStream)
      XCTAssertEqual(outgoing.value(forHTTPHeaderField: "Idempotency-Key"), "k")
    }

    func test_aVoteWhoseBodyCannotBeReadIsRecordedAndFailedButNeverForwarded() {
      let failed = expectation(description: "answered")
      let answer = AnswerBox()
      let unreadable = BodyRead(data: nil, failure: "stream error", trace: "test")
      hook.admit(voteRequest(key: "k-bad"), body: unreadable) { result in
        answer.failed = (try? result.get()) == nil
        failed.fulfill()
      }
      wait(for: [failed], timeout: 10)
      XCTAssertEqual(answer.failed, true)
      XCTAssertEqual(hook.votes.map(\.idempotencyKey), ["k-bad"])
      XCTAssertEqual(forwarded.value, 0)
    }

    // MARK: testhook-votes (phase 4C): what the UI tests read from the app

    private func parsed(_ json: String) throws -> [String: Any] {
      try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any], json)
    }

    private func votesIn(_ json: String) throws -> [[String: Any]] {
      try XCTUnwrap(try parsed(json)["votes"] as? [[String: Any]], json)
    }

    func test_R03_theVotesJsonListsEachRequestWithItsKeyBodyAndAnswer() throws {
      let status = StatusBox()
      wait(for: [send(voteRequest(key: "member-a.poll-1.k1"), session(), into: status)], timeout: 10)
      let json = hook.votesJSON
      XCTAssertEqual(try parsed(json)["holding"] as? Bool, false)
      let votes = try votesIn(json)
      XCTAssertEqual(votes.count, 1, json)
      XCTAssertEqual(votes.first?["key"] as? String, "member-a.poll-1.k1")
      XCTAssertEqual(votes.first?["body"] as? String, voteBody)
      XCTAssertEqual(votes.first?["status"] as? Int, 201)
      XCTAssertEqual(votes.first?["replay"] as? Bool, false)
      XCTAssertTrue(votes.first?["error"] is NSNull, json)
    }

    /// Phase 7B: the parity trace names a vote request by its path (R-07, docs/adr/0015).
    func test_R07_theVotesJsonGivesEachRequestsPath() throws {
      let status = StatusBox()
      wait(for: [send(voteRequest(key: "member-a.poll-1.k1"), session(), into: status)], timeout: 10)
      XCTAssertEqual(try votesIn(hook.votesJSON).first?["path"] as? String, "/polls/poll-1/votes")
    }

    func test_R03_aLostAnswerAndAReplayedRetryShowAsTwoAttemptsWithOneKey() throws {
      let attempts = Counter()
      hook.reset { request, deliver in
        attempts.increment()
        if attempts.value == 1 {
          deliver(.failure(URLError(.networkConnectionLost)))
          return
        }
        let response = HTTPURLResponse(
          url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Idempotent-Replay": "true"])
        deliver(.success((response!, Data(#"{"vote_id":"v1"}"#.utf8))))
      }
      let first = StatusBox()
      wait(for: [send(voteRequest(key: "k-same"), session(), into: first)], timeout: 10)
      let second = StatusBox()
      wait(for: [send(voteRequest(key: "k-same"), session(), into: second)], timeout: 10)
      let votes = try votesIn(hook.votesJSON)
      XCTAssertEqual(votes.compactMap { $0["key"] as? String }, ["k-same", "k-same"])
      XCTAssertTrue(votes[0]["status"] is NSNull)
      XCTAssertNotNil(votes[0]["error"] as? String)
      XCTAssertEqual(votes[1]["status"] as? Int, 200)
      XCTAssertEqual(votes[1]["replay"] as? Bool, true)
    }

    func test_R13_aHeldVoteIsListedWithNoAnswerYetAndHoldingIsShown() throws {
      hook.hold()
      let recorded = expectation(description: "recorded")
      hook.onRecord = { _ in recorded.fulfill() }
      let status = StatusBox()
      let answered = send(voteRequest(key: "k-held"), session(), into: status)
      wait(for: [recorded], timeout: 10)
      let json = hook.votesJSON
      XCTAssertEqual(try parsed(json)["holding"] as? Bool, true)
      XCTAssertEqual(try parsed(json)["held"] as? Int, 1)
      XCTAssertTrue(try votesIn(json).first?["status"] is NSNull, json)
      hook.release()
      wait(for: [answered], timeout: 10)
      XCTAssertEqual(try votesIn(hook.votesJSON).first?["status"] as? Int, 201)
    }

    func test_theDarwinNotificationNamesAreStable() {
      // Phase 4C's UI tests post these from the test runner (another process).
      XCTAssertEqual(TestHookNames.holdVotes, "org.matchday.live.testhooks.hold-votes")
      XCTAssertEqual(TestHookNames.releaseVotes, "org.matchday.live.testhooks.release-votes")
      XCTAssertEqual(TestHookNames.launchArgument, "-MATCHDAY_TEST_HOOKS")
    }
  }

  private final class StatusBox: @unchecked Sendable {
    var value: Int?
  }

  private final class AnswerBox: @unchecked Sendable {
    var failed: Bool?
  }

  private final class SentRequests: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [URLRequest] = []

    func append(_ request: URLRequest) { lock.withLock { list.append(request) } }

    var requests: [URLRequest] { lock.withLock { list } }
  }

  final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    func increment() { lock.withLock { count += 1 } }

    var value: Int { lock.withLock { count } }
  }
#endif
