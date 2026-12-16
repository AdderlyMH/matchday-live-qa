import XCTest

@testable import MatchdayCore

/// A vote endpoint the test answers by hand, one request at a time. The answer
/// reaches the flow at the next `time.run()`.
private final class FakeEndpoint: SendVote {
  final class Pending {
    let request: VoteRequest
    private let time: VirtualTime
    private let completion: (Result<VoteResponse, any Error>) -> Void

    init(_ request: VoteRequest, _ time: VirtualTime, _ completion: @escaping (Result<VoteResponse, any Error>) -> Void)
    {
      self.request = request
      self.time = time
      self.completion = completion
    }

    func resolve(_ status: Int, _ body: String?) {
      let completion = self.completion
      time.post { completion(.success(VoteResponse(status: status, body: body))) }
    }

    func reject() {
      let completion = self.completion
      time.post { completion(.failure(TransportError("connection reset"))) }
    }
  }

  private let time: VirtualTime
  private(set) var requests: [Pending] = []

  init(time: VirtualTime) { self.time = time }

  func send(_ request: VoteRequest, completion: @escaping (Result<VoteResponse, any Error>) -> Void) {
    requests.append(Pending(request, time, completion))
  }

  func last() -> Pending {
    guard let pending = requests.last else { fatalError("no request sent") }
    return pending
  }
}

private final class FlowEnv {
  let time = VirtualTime()
  let endpoint: FakeEndpoint
  var statuses: [VoteStatus] = []
  var keysMade = 0
  private(set) var flow: VoteFlow!

  init() {
    endpoint = FakeEndpoint(time: time)
    flow = VoteFlow(
      pollId: "poll-1",
      memberId: "member-a",
      sender: endpoint,
      scheduler: time,
      newKey: { [unowned self] in
        keysMade += 1
        return "key-\(keysMade)"
      },
      onChange: { [unowned self] in statuses.append($0) }
    )
  }

  /// Starts a vote and lets the request reach the endpoint.
  @discardableResult
  func vote(_ optionId: String) -> Bool {
    let started = flow.vote(optionId)
    time.run()
    return started
  }

  /// Answers the last request and lets the flow handle the answer.
  func answer(_ status: Int, _ body: String?) {
    endpoint.last().resolve(status, body)
    time.run()
  }

  func networkError() {
    endpoint.last().reject()
    time.run()
  }
}

/// Port of android/core VoteFlowTest (R-03, R-06, R-13).
final class VoteFlowTests: XCTestCase {
  func test_R03_sendsMemberOptionAndAnIdempotencyKey_voteSentThenVotedOn201() {
    let env = FlowEnv()
    XCTAssertTrue(env.vote("option-b"))
    XCTAssertEqual(env.flow.status, .sending(optionId: "option-b", attempt: 1))
    XCTAssertEqual(voteStatusText(env.flow.status), "Vote sent")
    XCTAssertEqual(
      env.endpoint.last().request,
      VoteRequest(pollId: "poll-1", memberId: "member-a", optionId: "option-b", idempotencyKey: "key-1")
    )
    env.answer(201, accepted("option-b"))
    XCTAssertEqual(env.flow.status, .voted(optionId: "option-b"))
    XCTAssertEqual(voteStatusText(env.flow.status), "Voted")
    XCTAssertEqual(env.statuses, [.sending(optionId: "option-b", attempt: 1), .voted(optionId: "option-b")])
  }

  func test_R03_a200IdempotentReplayAlsoMeansVotedEvenWithABodyItCannotRead() {
    let env = FlowEnv()
    env.vote("option-a")
    env.answer(200, "not json")
    XCTAssertEqual(env.flow.status, .voted(optionId: "option-a"))
  }

  func test_R03_aNetworkErrorRetriesWithTheSameKeyWithBackoffThenVotedOnTheReplay() {
    let env = FlowEnv()
    env.vote("option-b")
    env.networkError()
    XCTAssertEqual(env.flow.status, .sending(optionId: "option-b", attempt: 1))
    XCTAssertEqual(env.time.delays, [250])
    env.time.advance(250)
    XCTAssertEqual(env.endpoint.requests.count, 2)
    XCTAssertEqual(env.flow.status, .sending(optionId: "option-b", attempt: 2))
    env.answer(503, #"{"error":"injected_failure"}"#)
    XCTAssertEqual(env.time.delays, [500])
    env.time.advance(500)
    env.answer(200, accepted("option-b"))
    XCTAssertEqual(env.flow.status, .voted(optionId: "option-b"))
    XCTAssertEqual(Set(env.endpoint.requests.map(\.request.idempotencyKey)), ["key-1"])
    XCTAssertEqual(env.keysMade, 1)
  }

  func test_R03_after5FailedAttemptsItStops_couldNotSendVote() {
    let env = FlowEnv()
    env.vote("option-c")
    for _ in 0..<maxVoteAttempts {
      env.answer(500, "{}")
      env.time.advance(10_000)
    }
    XCTAssertEqual(maxVoteAttempts, 5)
    XCTAssertEqual(env.endpoint.requests.count, maxVoteAttempts)
    XCTAssertEqual(env.time.history, [250, 500, 1000, 2000])
    XCTAssertEqual(env.flow.status, .failed(optionId: "option-c"))
    XCTAssertEqual(voteStatusText(env.flow.status), "Could not send vote")
  }

  func test_R03_afterFailingTheSameOptionRetriesWithTheSameKeyAndAnotherOptionIsRefused() {
    let env = FlowEnv()
    env.vote("option-c")
    for _ in 0..<maxVoteAttempts {
      env.networkError()
      env.time.advance(10_000)
    }
    XCTAssertFalse(env.vote("option-a"))
    XCTAssertTrue(env.vote("option-c"))
    XCTAssertEqual(env.endpoint.last().request.idempotencyKey, "key-1")
    XCTAssertEqual(env.endpoint.last().request.optionId, "option-c")
  }

  func test_R03_neverSendsASecondVoteForAnotherOptionWhileSendingOrOnceVoted() {
    let env = FlowEnv()
    env.vote("option-a")
    XCTAssertFalse(env.vote("option-b"))
    XCTAssertFalse(env.vote("option-a"))
    env.answer(201, accepted("option-a"))
    XCTAssertFalse(env.vote("option-b"))
    XCTAssertEqual(env.endpoint.requests.count, 1)
  }

  func test_R03_409AlreadyVotedShowsTheOptionTheyVotedFor() {
    let env = FlowEnv()
    env.vote("option-b")
    env.answer(409, #"{"error":"already_voted","option_id":"option-a"}"#)
    XCTAssertEqual(env.flow.status, .alreadyVoted(optionId: "option-a"))
    XCTAssertEqual(
      voteStatusText(env.flow.status) { $0 == "option-a" ? "Lumen Bay" : $0 },
      "Already voted: Lumen Bay"
    )
    XCTAssertFalse(env.vote("option-c"))
  }

  func test_R13_409PollClosedIsFinalAndNotCounted() {
    let env = FlowEnv()
    env.vote("option-b")
    env.answer(409, #"{"error":"poll_closed"}"#)
    XCTAssertEqual(env.flow.status, .pollClosed(optionId: "option-b"))
    XCTAssertEqual(voteStatusText(env.flow.status), "Poll closed: vote not counted")
    XCTAssertEqual(env.time.pending, 0)
    XCTAssertFalse(env.vote("option-b"))
  }

  func test_R01_409PollNotOpenIsRetriedWithTheSameKey() {
    let env = FlowEnv()
    env.vote("option-b")
    env.answer(409, #"{"error":"poll_not_open"}"#)
    env.time.advance(250)
    XCTAssertEqual(env.endpoint.requests.count, 2)
    XCTAssertEqual(env.endpoint.last().request.idempotencyKey, "key-1")
  }

  func test_anAnswerThatRetryingCannotFixFailsAtOnce() {
    let cases: [(Int, String?)] = [
      (422, #"{"error":"unknown_option"}"#),
      (400, #"{"error":"invalid body"}"#),
      (404, #"{"error":"unknown_poll"}"#),
      (409, #"{"error":"something_new"}"#),
      (409, "nope"),
      (418, "teapot"),
      (302, nil),
    ]
    for (status, body) in cases {
      let env = FlowEnv()
      env.vote("option-b")
      env.answer(status, body)
      XCTAssertEqual(env.flow.status, .failed(optionId: "option-b"), "\(status) \(body ?? "nil")")
      XCTAssertEqual(env.time.pending, 0)
    }
  }

  func test_a409AlreadyVotedWithNoOptionIdStillReadsWellAndIdleIsEmpty() {
    XCTAssertEqual(voteStatusText(.alreadyVoted(optionId: nil)), "Already voted")
    XCTAssertEqual(voteStatusText(.idle), "")
  }

  func test_R06_theKillSwitchRefusesNewVotesAndCancelsAScheduledRetry() {
    let env = FlowEnv()
    env.flow.setEnabled(false)
    XCTAssertFalse(env.vote("option-a"))
    env.flow.setEnabled(true)
    env.vote("option-a")
    env.networkError()
    XCTAssertEqual(env.time.pending, 1)
    env.flow.setEnabled(false)
    XCTAssertEqual(env.time.pending, 0)
    XCTAssertEqual(env.flow.status, .failed(optionId: "option-a"))
    env.flow.setEnabled(false)  // no-op
    env.time.advance(10_000)
    XCTAssertEqual(env.endpoint.requests.count, 1)
  }

  func test_R06_aRetryableAnswerThatArrivesAfterTheKillSwitchFailsInsteadOfRetrying() {
    let env = FlowEnv()
    env.vote("option-a")
    env.flow.setEnabled(false)  // nothing scheduled yet: status stays sending
    XCTAssertEqual(env.flow.status, .sending(optionId: "option-a", attempt: 1))
    env.networkError()
    XCTAssertEqual(env.flow.status, .failed(optionId: "option-a"))
    XCTAssertEqual(env.time.pending, 0)
  }

  func test_R13_aResponseThatArrivesAfterTheKillSwitchStillSetsTheOutcome_theServerDecides() {
    let env = FlowEnv()
    env.vote("option-a")
    env.flow.setEnabled(false)
    env.answer(201, accepted("option-a"))
    XCTAssertEqual(env.flow.status, .voted(optionId: "option-a"))
  }

  func test_disposeCancelsAScheduledRetryAndRefusesNewVotes() {
    let env = FlowEnv()
    env.vote("option-a")
    env.networkError()
    XCTAssertEqual(env.time.pending, 1)
    env.flow.dispose()
    XCTAssertEqual(env.time.pending, 0)
    XCTAssertFalse(env.vote("option-a"))
  }

  func test_disposeIgnoresTheAnswerToARequestStillInFlight() {
    let env = FlowEnv()
    env.vote("option-a")
    env.flow.dispose()
    let seen = env.statuses.count
    env.answer(201, accepted("option-a"))
    XCTAssertEqual(env.statuses.count, seen)
    XCTAssertEqual(env.flow.status, .sending(optionId: "option-a", attempt: 1))
  }
}
