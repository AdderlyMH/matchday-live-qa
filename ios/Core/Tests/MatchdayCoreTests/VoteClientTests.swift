import XCTest

@testable import MatchdayCore

private let voteUrl = "ws://vote.test:4100/live"

private final class VoteEnv {
  let time = VirtualTime()
  let transport = FakeTransport()
  var tallies: [TallyState] = []
  var statuses: [ConnectionStatus] = []
  private(set) var client: VoteClient!

  init() {
    client = VoteClient(
      url: voteUrl,
      transport: transport,
      scheduler: time,
      onTallies: { [unowned self] in tallies.append($0) },
      onStatus: { [unowned self] in statuses.append($0) }
    )
  }
}

private func parsed(_ text: String) -> VoteMessage {
  guard let message = parseVoteMessage(text) else { fatalError("fixture does not parse: \(text)") }
  return message
}

/// Port of android/core VoteClientTest.
final class VoteClientTests: XCTestCase {
  private let openPoll = VoteMsg.tallyJson()
  private lazy var base = reduceTallies([:], parsed(VoteMsg.tallySnapshot(openPoll)))

  func test_tallySnapshotReplacesEverythingHeld() {
    XCTAssertEqual(
      base,
      ["poll-1": PollTally(pollId: "poll-1", state: "open", counts: ["option-a": 1], total: 1, version: 1)]
    )
    XCTAssertEqual(reduceTallies(base, parsed(VoteMsg.tallySnapshot())), [:])
  }

  func test_R04_aTallyWithALowerVersionThanHeldIsDroppedAndEqualOrHigherIsApplied() {
    let newer = reduceTallies(base, parsed(VoteMsg.tally("poll-1", ["option-a": 3], 3)))
    XCTAssertEqual(
      newer["poll-1"],
      PollTally(pollId: "poll-1", state: "open", counts: ["option-a": 3], total: 3, version: 3)
    )
    // Kotlin checks `assertSame`: here "unchanged" is an explicit nil.
    XCTAssertNil(reduceTalliesIfChanged(newer, parsed(VoteMsg.tally("poll-1", ["option-a": 2], 2))))
    XCTAssertEqual(reduceTallies(newer, parsed(VoteMsg.tally("poll-1", ["option-a": 2], 2))), newer)
    XCTAssertEqual(reduceTallies(newer, parsed(VoteMsg.tally("poll-1", ["option-a": 3], 3)))["poll-1"]?.version, 3)
  }

  func test_aTallyForAPollNotHeldYetIsAdded() {
    XCTAssertEqual(
      reduceTallies([:], parsed(VoteMsg.tally("poll-2", ["x": 1], 1)))["poll-2"],
      PollTally(pollId: "poll-2", state: nil, counts: ["x": 1], total: 1, version: 1)
    )
  }

  func test_R04_pollStateMovesForwardOnly_aLateOpenDoesNotReopenAClosedPoll() {
    let closed = reduceTallies(base, parsed(VoteMsg.pollState("poll-1", "closed", 1)))
    XCTAssertEqual(closed["poll-1"]?.state, "closed")
    XCTAssertNil(reduceTalliesIfChanged(closed, parsed(VoteMsg.pollState("poll-1", "open", 1))))
    XCTAssertEqual(
      reduceTallies([:], parsed(VoteMsg.pollState("poll-3", "open", 0)))["poll-3"],
      PollTally(pollId: "poll-3", state: "open", counts: [:], total: 0, version: 0)
    )
    let bumped = reduceTallies(base, parsed(VoteMsg.pollState("poll-1", "closed", 7)))
    XCTAssertEqual(
      bumped["poll-1"],
      PollTally(pollId: "poll-1", state: "closed", counts: ["option-a": 1], total: 1, version: 7)
    )
  }

  func test_R08_anUnknownPollStateValueIsKeptAsIs() {
    let odd = reduceTallies(base, parsed(VoteMsg.pollState("poll-1", "paused", 1)))
    XCTAssertEqual(odd["poll-1"]?.state, "paused")
  }

  func test_connectsReportsTalliesFromEachMessageAndTheStatus() {
    let env = VoteEnv()
    env.client.start()
    let socket = env.transport.last()
    XCTAssertEqual(socket.url, voteUrl)
    socket.send(VoteMsg.tallySnapshot(openPoll))
    socket.send(VoteMsg.tally("poll-1", ["option-a": 2], 2))
    XCTAssertEqual(env.tallies.map { $0["poll-1"]?.version }, [1, 2])
    XCTAssertEqual(env.statuses, [.connecting, .connected])
    env.client.start()  // a second start does nothing
    XCTAssertEqual(env.transport.sockets.count, 1)
  }

  func test_R08_unknownMessagesAndGarbageAreIgnored() {
    let env = VoteEnv()
    env.client.start()
    let socket = env.transport.last()
    socket.send(VoteMsg.tallySnapshot(openPoll))
    socket.send(#"{"type":"leaderboard"}"#)
    socket.send("][")
    XCTAssertEqual(env.tallies.count, 1)
  }

  func test_R04_aLowerVersionTallyIsNotReportedAgain() {
    let env = VoteEnv()
    env.client.start()
    let socket = env.transport.last()
    socket.send(VoteMsg.tallySnapshot(VoteMsg.tallyJson(version: 5)))
    socket.send(VoteMsg.tally("poll-1", ["option-a": 1], 4))
    XCTAssertEqual(env.tallies.count, 1)
  }

  func test_R02_close4001NewRunReconnectsAtOnceAndTheNewTallySnapshotReplacesVersions() {
    let env = VoteEnv()
    env.client.start()
    let socket = env.transport.last()
    socket.send(VoteMsg.tallySnapshot(VoteMsg.tallyJson(version: 9)))
    socket.drop(LiveClient.closeNewRun)
    XCTAssertEqual(env.time.delays, [0])
    env.time.run()
    let next = env.transport.last()
    XCTAssertEqual(env.transport.sockets.count, 2)
    next.send(VoteMsg.tallySnapshot())
    next.send(VoteMsg.tally("poll-1", ["option-b": 1], 1))
    XCTAssertEqual(
      env.tallies.last?["poll-1"],
      PollTally(pollId: "poll-1", state: nil, counts: ["option-b": 1], total: 1, version: 1)
    )
  }

  func test_R03_otherClosesReconnectWithBackoffAndShowReconnectingUntilAMessageArrives() {
    let env = VoteEnv()
    env.client.start()
    env.transport.last().send(VoteMsg.tallySnapshot())
    env.transport.last().drop(1006)
    XCTAssertEqual(env.statuses.last, .reconnecting)
    XCTAssertEqual(env.time.delays, [250])
    env.time.advance(250)
    env.transport.last().drop(1006)
    XCTAssertEqual(env.time.delays, [500])
    env.time.advance(500)
    env.transport.last().send(VoteMsg.tallySnapshot())
    XCTAssertEqual(env.statuses.last, .connected)
    XCTAssertEqual(env.transport.sockets.count, 3)
  }

  func test_stopClosesAndNeverReconnects() {
    let env = VoteEnv()
    env.client.start()
    let socket = env.transport.last()
    env.client.stop()
    XCTAssertTrue(socket.closedByClient)
    env.time.advance(10_000)
    XCTAssertEqual(env.transport.sockets.count, 1)
  }
}
