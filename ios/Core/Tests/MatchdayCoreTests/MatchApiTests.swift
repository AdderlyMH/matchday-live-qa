import XCTest

@testable import MatchdayCore

private let settings = MatchSettings(
  member: "member-a", liveUrl: "http://sim.test:4000", voteUrl: "http://vote.test:4100")

/// Calls a callback API and returns what it answered once the virtual time ran.
private func answer<T>(_ time: VirtualTime, _ call: (@escaping (Result<T, any Error>) -> Void) -> Void) -> Result<
  T, any Error
>? {
  var result: Result<T, any Error>?
  call { result = $0 }
  time.run()
  return result
}

private func message<T>(_ result: Result<T, any Error>?) -> String? {
  guard case .failure(let error)? = result else { return nil }
  return (error as? TransportError)?.message
}

/// Port of android/core MatchApiTest, plus the scheduler helpers it covered.
final class MatchApiTests: XCTestCase {
  func test_R01_getPollsReadsLiveSimPolls() throws {
    let time = VirtualTime()
    let http = FakeHttp(time: time)
    let result = answer(time) { MatchApi(settings: settings, http: http).getPolls(completion: $0) }
    XCTAssertEqual(try XCTUnwrap(result).get(), [poll1])
    XCTAssertEqual(http.requests[0].method, "GET")
    XCTAssertEqual(http.requests[0].url, "http://sim.test:4000/polls")
  }

  func test_getPollsFailsOnANon2xxAnswerOrABodyItCannotRead() {
    let time = VirtualTime()
    let unavailable = FakeHttp(time: time, pollsStatus: 503)
    XCTAssertEqual(
      message(answer(time) { MatchApi(settings: settings, http: unavailable).getPolls(completion: $0) }),
      "GET /polls: 503"
    )
    let odd = FakeHttp(time: time, pollsBody: "\"nope\"")
    XCTAssertEqual(
      message(answer(time) { MatchApi(settings: settings, http: odd).getPolls(completion: $0) }),
      "GET /polls: unreadable body"
    )
    let low = FakeHttp(time: time, pollsStatus: 199)
    XCTAssertEqual(
      message(answer(time) { MatchApi(settings: settings, http: low).getPolls(completion: $0) }),
      "GET /polls: 199"
    )
  }

  func test_aGetThatGetsNoAnswerPassesTheTransportErrorOn() {
    let time = VirtualTime()
    let http = Unreachable()
    let result = answer(time) { MatchApi(settings: settings, http: http).getTime(completion: $0) }
    XCTAssertEqual(message(result), "offline")
  }

  func test_R05_getTimeReadsLiveSimTimeAndFailsOnABadAnswer() throws {
    let time = VirtualTime()
    let http = FakeHttp(time: time, timeBody: #"{"virtual_ms":42,"running":true,"mode":"realtime"}"#)
    let result = answer(time) { MatchApi(settings: settings, http: http).getTime(completion: $0) }
    XCTAssertEqual(try XCTUnwrap(result).get(), TimeResponse(virtualMs: 42, running: true, mode: "realtime"))
    http.timeBody = "{}"
    XCTAssertEqual(
      message(answer(time) { MatchApi(settings: settings, http: http).getTime(completion: $0) }),
      "GET /time: unreadable body"
    )
  }

  func test_R03_aVotePostsMemberAndOptionAsJsonWithTheIdempotencyKeyAndReturnsAnyAnswer() throws {
    let time = VirtualTime()
    let http = FakeHttp(time: time)
    let api = MatchApi(settings: settings, http: http)
    var result: Result<VoteResponse, any Error>?
    api.send(VoteRequest(pollId: "poll 1", memberId: "member-\"a\"", optionId: "option-b", idempotencyKey: "key-1")) {
      result = $0
    }
    time.run()
    let request = http.lastVote().request
    XCTAssertEqual(request.method, "POST")
    XCTAssertEqual(request.url, "http://vote.test:4100/polls/poll%201/votes")
    XCTAssertEqual(request.headers, ["content-type": "application/json", "Idempotency-Key": "key-1"])
    XCTAssertEqual(request.body, #"{"member_id":"member-\"a\"","option_id":"option-b"}"#)
    http.lastVote().respond(409, #"{"error":"poll_closed"}"#)
    time.run()
    XCTAssertEqual(try XCTUnwrap(result).get(), VoteResponse(status: 409, body: #"{"error":"poll_closed"}"#))
  }

  func test_aPollIdIsEncodedLikeAFormValueWithSpacesAsPercent20() {
    XCTAssertEqual(encodePathSegment("poll 1/ä*~+"), "poll%201%2F%C3%A4*%7E%2B")
    XCTAssertEqual(encodePathSegment("Poll_1.a-b"), "Poll_1.a-b")
  }

  func test_R03_theIdempotencyKeyIsMemberPollAnd128RandomBitsInHexVisibleAsciiAtMost200Chars() {
    var fill: UInt8 = 0
    let make = createKeyMaker(member: "member-a") { bytes in
      for i in bytes.indices {
        bytes[i] = fill
        fill &+= 1
      }
    }
    XCTAssertEqual(make("poll-1"), "member-a.poll-1.000102030405060708090a0b0c0d0e0f")
    XCTAssertEqual(make("poll-1"), "member-a.poll-1.101112131415161718191a1b1c1d1e1f")
    let odd = createKeyMaker(member: "m é") { bytes in
      for i in bytes.indices { bytes[i] = 0xff }
    }(String(repeating: "p", count: 300))
    XCTAssertLessThanOrEqual(odd.count, 200)
    XCTAssertTrue(odd.unicodeScalars.allSatisfy { (0x21...0x7e).contains($0.value) })
    XCTAssertTrue(odd.hasPrefix("m__.ppp"))
    XCTAssertTrue(odd.hasSuffix(".ffffffffffffffffffffffffffffffff"))
  }

  func test_webSocketUrlsComeFromTheHttpBasesWssForHttps() {
    XCTAssertEqual(toWebSocketUrl("http://10.0.2.2:4000", "/live"), "ws://10.0.2.2:4000/live")
    XCTAssertEqual(toWebSocketUrl("https://sim.example.test/", "/live"), "wss://sim.example.test/live")
    XCTAssertEqual(toWebSocketUrl("ws://already", "/live"), "ws://already/live")
  }

  func test_backoffIs250msDoublingCappedAt5s() {
    XCTAssertEqual((0...6).map(backoffDelay), [250, 500, 1000, 2000, 4000, 5000, 5000])
    XCTAssertEqual(backoffDelay(100), backoffMaxMs)
    XCTAssertEqual(backoffStartMs, 250)
    XCTAssertEqual(backoffMaxMs, 5000)
  }

  func test_cancelRunsItsActionOnceAndTheTestSchedulerCancelsTimersAndFrames() {
    var cancelled = 0
    let cancel = Cancel { cancelled += 1 }
    cancel.cancel()
    cancel.cancel()
    XCTAssertEqual(cancelled, 1)

    let time = VirtualTime()
    var ran: [String] = []
    _ = time.schedule(afterMs: 100) { ran.append("timer") }
    time.schedule(afterMs: 100) { ran.append("cancelled") }.cancel()
    _ = time.frame { ran.append("frame") }
    time.frame { ran.append("cancelled frame") }.cancel()
    time.advance(99)
    XCTAssertEqual(ran, [])
    time.advance(1)
    XCTAssertEqual(ran, ["timer"])
    time.paint()
    XCTAssertEqual(ran, ["timer", "frame"])
  }
}

/// An HTTP transport with no network: every request fails at once.
private final class Unreachable: HttpTransport {
  func request(
    method: String,
    url: String,
    headers: [String: String],
    body: String?,
    completion: @escaping (Result<HttpResponse, any Error>) -> Void
  ) {
    completion(.failure(TransportError("offline")))
  }
}
