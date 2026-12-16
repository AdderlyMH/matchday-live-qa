import Foundation
import MatchdayCore
import XCTest

@testable import MatchdayNet

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The URLSession HTTP adapter (android/app OkHttpHttpTransport): requests
/// built as the core asks, answers of any status passed on, no retries, every
/// completion on the core's thread.
final class HttpTransportTests: XCTestCase {
  private let core = TestCoreQueue()

  override func setUp() {
    super.setUp()
    StubProtocol.state.reset()
  }

  private func transport() -> URLSessionHttpTransport {
    URLSessionHttpTransport(session: makeSession(protocolClasses: [StubProtocol.self]), thread: core.thread)
  }

  /// Sends one request through the transport (from the core thread) and waits for its completion.
  private func send(
    _ transport: URLSessionHttpTransport,
    _ method: String,
    _ url: String,
    headers: [String: String] = [:],
    body: String? = nil
  ) -> (result: Result<HttpResponse, any Error>?, onCoreThread: Bool) {
    let done = expectation(description: "completion")
    let box = ResultBox()
    let core = self.core
    let target = CoreBound(transport)
    core.queue.async {
      target.value.request(method: method, url: url, headers: headers, body: body) { result in
        box.result = result
        box.onCoreThread = core.isCurrent
        done.fulfill()
      }
    }
    wait(for: [done], timeout: 10)
    return (box.result, box.onCoreThread)
  }

  // MARK: building the request

  func test_R03_aVoteRequestCarriesMethodBodyJsonContentTypeAndTheIdempotencyKey() throws {
    let request = try makeURLRequest(
      method: "POST",
      url: "http://vote.test:4100/polls/poll-1/votes",
      headers: ["Idempotency-Key": "member-a.poll-1.00ff"],
      body: #"{"member_id":"member-a","option_id":"option-b"}"#
    )
    XCTAssertEqual(request.httpMethod, "POST")
    XCTAssertEqual(request.url?.absoluteString, "http://vote.test:4100/polls/poll-1/votes")
    XCTAssertEqual(request.value(forHTTPHeaderField: "Idempotency-Key"), "member-a.poll-1.00ff")
    XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
    XCTAssertEqual(request.httpBody, Data(#"{"member_id":"member-a","option_id":"option-b"}"#.utf8))
    XCTAssertEqual(request.timeoutInterval, requestTimeoutSeconds)
  }

  func test_aContentTypeTheCoreSetsIsKeptAndAGetHasNoBodyAndNoContentType() throws {
    let post = try makeURLRequest(
      method: "POST", url: "http://x.test/a", headers: ["content-type": "text/plain"], body: "hi")
    XCTAssertEqual(post.value(forHTTPHeaderField: "Content-Type"), "text/plain")
    let get = try makeURLRequest(method: "GET", url: "http://x.test/polls", headers: [:], body: nil)
    XCTAssertEqual(get.httpMethod, "GET")
    XCTAssertNil(get.httpBody)
    XCTAssertNil(get.value(forHTTPHeaderField: "Content-Type"))
  }

  func test_aUrlThatIsNotHttpIsRefused() {
    XCTAssertThrowsError(try makeURLRequest(method: "GET", url: "not a url", headers: [:], body: nil)) { error in
      XCTAssertEqual((error as? TransportError)?.message, "GET not a url: invalid URL")
    }
    XCTAssertThrowsError(try makeURLRequest(method: "GET", url: "ftp://x.test/a", headers: [:], body: nil))
  }

  // MARK: mapping the answer

  func test_anyStatusIsAnAnswer_onlyNoAnswerIsAFailure() throws {
    let url = try XCTUnwrap(URL(string: "http://x.test/a"))
    let conflict = HTTPURLResponse(url: url, statusCode: 409, httpVersion: nil, headerFields: nil)
    let answer = httpResult(
      data: Data(#"{"error":"poll_closed"}"#.utf8), response: conflict, error: nil, label: "POST a")
    XCTAssertEqual(try answer.get(), HttpResponse(status: 409, body: #"{"error":"poll_closed"}"#))

    let empty = httpResult(data: nil, response: conflict, error: nil, label: "POST a")
    XCTAssertEqual(try empty.get(), HttpResponse(status: 409, body: ""))

    let reset = httpResult(data: nil, response: nil, error: URLError(.networkConnectionLost), label: "POST a")
    XCTAssertThrowsError(try reset.get()) { error in
      XCTAssertTrue((error as? TransportError)?.message.hasPrefix("POST a: no answer") ?? false, "\(error)")
    }

    let notHttp = httpResult(
      data: Data(),
      response: URLResponse(url: url, mimeType: nil, expectedContentLength: 0, textEncodingName: nil),
      error: nil,
      label: "GET a"
    )
    XCTAssertThrowsError(try notHttp.get())
  }

  // MARK: through URLSession (stubbed, no server)

  func test_aGetAnswerArrivesOnTheCoreThreadWithItsBody() throws {
    StubProtocol.state.respond(.init(status: 200, body: #"{"virtual_ms":5,"running":false,"mode":"manual"}"#))
    let (result, onCoreThread) = send(transport(), "GET", "http://sim.test:4000/time")
    XCTAssertTrue(onCoreThread)
    XCTAssertEqual(try XCTUnwrap(result).get().body, #"{"virtual_ms":5,"running":false,"mode":"manual"}"#)
    XCTAssertEqual(StubProtocol.state.requests.map { $0.url?.absoluteString }, ["http://sim.test:4000/time"])
  }

  func test_R13_a409IsPassedOnAsAnAnswerForTheCoreToRead() throws {
    StubProtocol.state.respond(.init(status: 409, body: #"{"error":"already_voted","option_id":"option-a"}"#))
    let (result, _) = send(
      transport(),
      "POST",
      "http://vote.test:4100/polls/poll-1/votes",
      headers: ["Idempotency-Key": "k-1"],
      body: "{}"
    )
    XCTAssertEqual(try XCTUnwrap(result).get().status, 409)
    XCTAssertEqual(StubProtocol.state.requests.first?.value(forHTTPHeaderField: "Idempotency-Key"), "k-1")
  }

  func test_R03_aLostConnectionIsAFailureOnTheCoreThreadAndTheTransportDoesNotRetry() {
    StubProtocol.state.fail(.networkConnectionLost)
    let (result, onCoreThread) = send(transport(), "POST", "http://vote.test:4100/polls/poll-1/votes", body: "{}")
    XCTAssertTrue(onCoreThread)
    XCTAssertThrowsError(try XCTUnwrap(result).get())
    XCTAssertEqual(StubProtocol.state.requests.count, 1)  // the core retries, with the same key, on its backoff
  }

  func test_anInvalidUrlFailsOnTheCoreThreadWithoutARequest() {
    let (result, onCoreThread) = send(transport(), "GET", "::nope")
    XCTAssertTrue(onCoreThread)
    XCTAssertThrowsError(try XCTUnwrap(result).get())
    XCTAssertEqual(StubProtocol.state.requests.count, 0)
  }

  func test_theSessionHasNoCacheNoCookiesAndPutsExtraProtocolsFirst() {
    let session = makeSession(protocolClasses: [StubProtocol.self])
    let config = session.configuration
    XCTAssertNil(config.urlCache)
    XCTAssertFalse(config.httpShouldSetCookies)
    XCTAssertEqual(config.timeoutIntervalForRequest, requestTimeoutSeconds)
    XCTAssertTrue(config.protocolClasses?.first == StubProtocol.self)
  }
}

/// Written on the core queue, read by the test after it waited.
private final class ResultBox: @unchecked Sendable {
  var result: Result<HttpResponse, any Error>?
  var onCoreThread = false
}
