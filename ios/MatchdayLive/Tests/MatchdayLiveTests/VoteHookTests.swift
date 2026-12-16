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

    override func setUp() {
      super.setUp()
      let forwarded = self.forwarded
      hook.reset { request, deliver in
        forwarded.increment()
        let url = request.url ?? URL(fileURLWithPath: "/")
        let response = HTTPURLResponse(url: url, statusCode: 201, httpVersion: "HTTP/1.1", headerFields: nil)
        deliver(.success((response!, Data(#"{"vote_id":"v1"}"#.utf8))))
      }
    }

    override func tearDown() {
      hook.reset()
      super.tearDown()
    }

    private func session() -> URLSession {
      let config = URLSessionConfiguration.ephemeral
      config.protocolClasses = [VoteRequestInterceptor.self] + (config.protocolClasses ?? [])
      return URLSession(configuration: config)
    }

    private func voteRequest(key: String) -> URLRequest {
      var request = URLRequest(url: URL(string: "http://127.0.0.1:5100/polls/poll-1/votes")!)
      request.httpMethod = "POST"
      request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = Data(#"{"member_id":"member-a","option_id":"option-b"}"#.utf8)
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
      #if os(Linux)
        // swift-corelibs-foundation gives a custom URLProtocol no request body (no httpBody, no
        // stream). The app runs only on Apple platforms, where the body arrives as a stream:
        // this assertion runs in the ios-app CI job on the simulator.
        XCTAssertNil(hook.votes.first?.body)
      #else
        XCTAssertEqual(hook.votes.first?.body, #"{"member_id":"member-a","option_id":"option-b"}"#)
      #endif
      XCTAssertEqual(hook.votes.first?.url, "http://127.0.0.1:5100/polls/poll-1/votes")
      XCTAssertEqual(forwarded.value, 1)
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
      XCTAssertEqual(requestBody(request), body)
      XCTAssertNil(requestBody(URLRequest(url: URL(string: "http://x/")!)))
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

  final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    func increment() { lock.withLock { count += 1 } }

    var value: Int { lock.withLock { count } }
  }
#endif
