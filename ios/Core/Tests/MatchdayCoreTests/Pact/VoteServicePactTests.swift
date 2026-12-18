import MatchdayTestKit
import XCTest

@testable import MatchdayCore

// iOS's contract with vote-service (contracts/pacts/ios-vote-service.json, ADR
// 0013 phase 5B). Every message MatchdayCore handles from vote-service GET
// /live (tally_snapshot, poll_state, tally) goes through its real decoder and
// VoteClient, and the vote POST goes through its real MatchApi and VoteFlow,
// for each answer the client acts on: 201 counted, 200 idempotent replay, 409
// already_voted, 409 poll_closed. `final` on the last tally is not here: iOS
// decodes it but does nothing with it (vote-service's own examples check it).
//
// Descriptions and provider states are tv-web's (contracts/provider-states.yaml).

private let pollId = "poll-1"
private let voted: [String: PactJSON] = [
  "member_id": "member-a", "option_id": "option-a", "idempotency_key": "member-a.poll-1.0f3c9a7e",
]

private func tally(_ state: String?, _ counts: [String: Int], _ version: Int) -> PollTally {
  PollTally(pollId: pollId, state: state, counts: counts, total: counts.values.reduce(0, +), version: version)
}

/// VoteClient over a fake socket on virtual time: every tally state it publishes, and its statuses.
private func tallies(_ messages: String...) -> (published: [TallyState], statuses: [ConnectionStatus]) {
  let time = VirtualTime()
  let transport = FakeTransport()
  var published: [TallyState] = []
  var statuses: [ConnectionStatus] = []
  let client = VoteClient(
    url: "ws://vote.test:4100/live",
    transport: transport,
    scheduler: time,
    onTallies: { published.append($0) },
    onStatus: { statuses.append($0) }
  )
  client.start()
  for message in messages { transport.last().send(message) }
  time.run()
  client.stop()
  return (published, statuses)
}

/// Records every answer the API gets, so a test can check the client read the server's body.
private final class Recording: SendVote {
  private let api: MatchApi
  private(set) var answers: [VoteResponse] = []

  init(_ api: MatchApi) { self.api = api }

  func send(_ request: VoteRequest, completion: @escaping (Result<VoteResponse, any Error>) -> Void) {
    api.send(request) { [unowned self] result in
      if case .success(let response) = result { answers.append(response) }
      completion(result)
    }
  }
}

/// Sends one vote through the real MatchApi and VoteFlow; returns the flow's final status and every answer.
private func vote(_ server: (VirtualTime) -> PactHttpServer, key: String, option: String) -> (
  VoteStatus, [VoteResponse]
) {
  let time = VirtualTime()
  let api = MatchApi(
    settings: MatchSettings(member: "member-a", liveUrl: "http://sim.test", voteUrl: "http://vote.test"),
    http: server(time)
  )
  let sender = Recording(api)
  let flow = VoteFlow(pollId: pollId, memberId: "member-a", sender: sender, scheduler: time, newKey: { key })
  flow.vote(option)
  time.run()
  return (flow.status, sender.answers)
}

private func votePost(key: String, option: String) -> PactRequest {
  PactRequest(
    method: "POST",
    path: "/polls/\(pollId)/votes",
    headers: ["content-type": "application/json", "Idempotency-Key": key],
    body: ["member_id": "member-a", "option_id": .string(option)]
  )
}

/// The 201 / 200 body: iOS reads all five fields to take option_id from it (parseVoteAccepted).
private func acceptedBody(_ option: String) -> PactBody {
  [
    "vote_id": .string("vote-1"),
    "poll_id": .string(pollId),
    "member_id": .string("member-a"),
    "option_id": .string(option),
    "accepted_at_seq": .integer(2),
  ]
}

final class VoteServicePactTests: XCTestCase {
  // One method for the whole pact (PactRecorder: --parallel may split methods across processes).
  func test_recordsThePactWithVoteService() {
    let pact = PactRecorder(provider: "vote-service", test: self)
    tallySnapshot(pact)
    pollStateOpen(pact)
    pollStateClosed(pact)
    tallyAfterAVote(pact)
    counted(pact)
    replayed(pact)
    alreadyVoted(pact)
    pollClosed(pact)
    XCTAssertEqual(pact.pact.recorded.count, 8)
    pact.write()
  }

  /// The client replaces its tallies with every poll it lists, and is connected.
  private func tallySnapshot(_ pact: PactRecorder) {
    pact.message(
      "a tally snapshot with one open poll",
      given: PactProviderState("poll-1 is open and a member voted", params: voted),
      [
        "type": "tally_snapshot",
        "polls": .eachLike([
          "poll_id": .string(pollId),
          "state": .equal("open"),  // the client orders states: not_open < open < closed
          "counts": .like(["option-a": 1]),
          "total": .integer(1),
          "version": .integer(1),
        ]),
      ]
    ) { text in
      let (published, statuses) = tallies(text)
      XCTAssertEqual(published, [[pollId: tally("open", ["option-a": 1], 1)]])
      XCTAssertEqual(statuses, [.connecting, .connected])
    }
  }

  private func pollStateOpen(_ pact: PactRecorder) {
    pact.message(
      "a poll_state that opens poll-1",
      given: PactProviderState("poll-1 opens"),
      ["type": "poll_state", "poll_id": .string(pollId), "state": "open", "version": .integer(0)]
    ) { text in
      XCTAssertEqual(tallies(VoteMsg.tallySnapshot(), text).published.last, [pollId: tally("open", [:], 0)])
    }
  }

  /// The client marks the poll closed and keeps its counts.
  private func pollStateClosed(_ pact: PactRecorder) {
    pact.message(
      "a poll_state that closes poll-1",
      given: PactProviderState("poll-1 closes after a vote", params: ["option_id": "option-a"]),
      ["type": "poll_state", "poll_id": .string(pollId), "state": "closed", "version": .integer(1)]
    ) { text in
      let open = VoteMsg.tallySnapshot(
        VoteMsg.tallyJson(pollId: pollId, state: "open", counts: ["option-a": 1], version: 1))
      XCTAssertEqual(tallies(open, text).published.last, [pollId: tally("closed", ["option-a": 1], 1)])
    }
  }

  /// The client shows the new counts, and keeps a higher version it already has (R-04).
  private func tallyAfterAVote(_ pact: PactRecorder) {
    pact.message(
      "a tally after a vote",
      given: PactProviderState("a vote is accepted in poll-1", params: ["option_id": "option-a"]),
      [
        "type": "tally", "poll_id": .string(pollId), "counts": .like(["option-a": 1]), "total": .integer(1),
        "version": .integer(1),
      ]
    ) { text in
      let open = VoteMsg.tallySnapshot(
        VoteMsg.tallyJson(pollId: pollId, state: "open", counts: ["option-a": 0], version: 0))
      XCTAssertEqual(tallies(open, text).published.last, [pollId: tally("open", ["option-a": 1], 1)])
      let newer = VoteMsg.tallySnapshot(
        VoteMsg.tallyJson(pollId: pollId, state: "open", counts: ["option-a": 5], version: 5))
      XCTAssertEqual(tallies(newer, text).published.count, 1, "a stale tally publishes nothing")
    }
  }

  /// 201: counted; the client shows Voted with the option the server counted.
  private func counted(_ pact: PactRecorder) {
    let key = "member-a.poll-1.0f3c9a7e"
    pact.http(
      "a vote that is counted",
      given: PactProviderState("poll-1 is open"),
      request: votePost(key: key, option: "option-a"),
      response: PactResponse(status: 201, body: acceptedBody("option-a"))
    ) { server in
      let (status, answers) = vote(server, key: key, option: "option-a")
      XCTAssertEqual(status, .voted(optionId: "option-a"))
      XCTAssertNotNil(parseVoteAccepted(answers.first?.body), "the client read the server's answer, not its own guess")
    }
  }

  /// 200: the same key again (a retry after a lost answer) is the idempotent replay; the client shows Voted.
  private func replayed(_ pact: PactRecorder) {
    let key = "member-a.poll-1.0f3c9a7e"
    pact.http(
      "the same vote again with the same key",
      given: PactProviderState("poll-1 is open and a member voted", params: voted),
      request: votePost(key: key, option: "option-a"),
      response: PactResponse(status: 200, body: acceptedBody("option-a"))
    ) { server in
      let (status, answers) = vote(server, key: key, option: "option-a")
      XCTAssertEqual(status, .voted(optionId: "option-a"))
      XCTAssertNotNil(parseVoteAccepted(answers.first?.body))
    }
  }

  /// 409 already_voted: the client shows the first vote, not the new one.
  private func alreadyVoted(_ pact: PactRecorder) {
    let key = "member-a.poll-1.5b21d4c8"
    pact.http(
      "a second vote from a member who already voted",
      given: PactProviderState("poll-1 is open and a member voted", params: voted),
      request: votePost(key: key, option: "option-b"),
      response: PactResponse(status: 409, body: ["error": "already_voted", "option_id": .string("option-a")])
    ) { server in
      XCTAssertEqual(vote(server, key: key, option: "option-b").0, .alreadyVoted(optionId: "option-a"))
    }
  }

  /// 409 poll_closed: the vote was not counted; the client says so and does not retry.
  private func pollClosed(_ pact: PactRecorder) {
    let key = "member-a.poll-1.77d0e2a1"
    pact.http(
      "a vote after the poll closed",
      given: PactProviderState("poll-1 is closed"),
      request: votePost(key: key, option: "option-b"),
      response: PactResponse(status: 409, body: ["error": "poll_closed"])
    ) { server in
      let (status, answers) = vote(server, key: key, option: "option-b")
      XCTAssertEqual(status, .pollClosed(optionId: "option-b"))
      XCTAssertEqual(answers.count, 1)
    }
  }
}
