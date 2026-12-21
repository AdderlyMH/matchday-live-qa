import XCTest

@testable import MatchdayCore

private let optionA = "poll-option--option-a"
private let optionB = "poll-option--option-b"

/// The whole store over fakes: real clients, reducers and focus plan; fake sockets, HTTP and frames.
private final class StoreEnv {
  let time = VirtualTime()
  let transport = FakeTransport()
  let http: FakeHttp
  var mono = 0
  private var keys = 0
  private(set) var store: MatchStore!

  /// Every state the store published, in order, starting with the first one
  /// (as a StateFlow collector sees them).
  var states: [UiState] = []

  init(member: String = "member-a", polls: String = pollsJson(poll1)) {
    http = FakeHttp(time: time, pollsBody: polls)
    store = MatchStore(
      settings: MatchSettings(member: member, liveUrl: "http://sim.test:4000", voteUrl: "http://vote.test:4100"),
      liveTransport: transport,
      http: http,
      scheduler: time,
      monotonic: { [unowned self] in mono },
      newKey: { [unowned self] pollId in
        keys += 1
        return "test-key-\(pollId)-\(keys)"
      }
    )
    states.append(store.state)
    store.observe { [unowned self] in states.append($0) }
  }

  var ui: UiState { store.state }

  func liveSocket() -> FakeSocket { transport.sockets.last { $0.url.hasPrefix("ws://sim.test") }! }

  func voteSocket() -> FakeSocket { transport.sockets.last { $0.url.hasPrefix("ws://vote.test") }! }

  /// Starts the store and answers both sockets: a live-sim snapshot and an empty tally snapshot.
  func connect(_ first: JSONValue = snapshotJson()) {
    store.start()
    time.run()
    liveSocket().send(Msg.snapshot(first))
    voteSocket().send(VoteMsg.tallySnapshot())
    time.paint()
  }

  /// Sends live-sim messages in this order, all before the next frame.
  func sendLive(_ messages: String...) {
    for message in messages { liveSocket().send(message) }
  }

  func paint() { time.paint() }

  /// The ad break ends and poll-1 opens.
  @discardableResult
  func pollOpened() -> StoreEnv {
    connect()
    sendLive(Msg.event(adBreakEnd), Msg.event(pollOpen))
    paint()
    return self
  }

  func activate(_ id: String) {
    store.activate(id)
    time.run()
  }
}

/// Port of android/core MatchStoreTest. Tests that check the core rule of a
/// shared scenario carry its id (test-plan/FORMAT.md, iOS naming); their JUnit
/// goes to reports/junit/ios-core/, which plan-check does not read, so they
/// never stand in for the 4C simulator tests.
final class MatchStoreTests: XCTestCase {
  func test_R01_thePollConfigIsFetchedBeforeTheFirstLiveConnection() {
    let env = StoreEnv()
    env.store.start()
    XCTAssertEqual(env.transport.sockets.count, 1)  // only the vote socket so far
    env.time.run()
    XCTAssertEqual(env.http.requests.map(\.url), ["http://sim.test:4000/polls", "http://sim.test:4000/time"])
    XCTAssertEqual(env.liveSocket().url, "ws://sim.test:4000/live")
    XCTAssertEqual(env.voteSocket().url, "ws://vote.test:4100/live")
  }

  func test_R01_aBurstIsPublishedAsOneState_nothingBeforeTheFrameExactlyOneAfter() {
    let env = StoreEnv()
    env.connect()
    let before = env.states.count
    env.sendLive(Msg.event(adBreakEnd), Msg.event(pollOpen))
    XCTAssertEqual(env.states.count, before)
    env.paint()
    XCTAssertEqual(env.states.count, before + 1)
  }

  /// VOTE-003 (R-01, R-04), order: both. `a`: arrival as emitted (seq order).
  func test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a() {
    assertPollOpensExactlyAsAdBreakEnds(arrival: [adBreakEnd, pollOpen])
  }

  /// VOTE-003, `b`: arrival reversed within the tick (poll_open, seq 2, first; seq unchanged).
  func test_VOTE_003_pollOpensExactlyAsAdBreakEnds__b() {
    assertPollOpensExactlyAsAdBreakEnds(arrival: [pollOpen, adBreakEnd])
  }

  private func assertPollOpensExactlyAsAdBreakEnds(
    arrival: [LiveEvent],
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    let env = StoreEnv()
    env.connect()
    let from = env.states.count
    for e in arrival { env.sendLive(Msg.event(e)) }
    env.paint()
    let after = env.states[from...]
    XCTAssertFalse(after.isEmpty, file: file, line: line)
    XCTAssertTrue(after.allSatisfy { !($0.adVisible && $0.poll != nil) }, "both overlays", file: file, line: line)
    XCTAssertTrue(after.allSatisfy { $0.adVisible || $0.poll != nil }, "neither overlay", file: file, line: line)
    XCTAssertEqual(env.ui.poll?.options.map(\.id), ["option-a", "option-b", "option-c"], file: file, line: line)
    XCTAssertEqual(env.ui.focus, optionA, file: file, line: line)
    XCTAssertEqual(env.ui.playerState, playerPlaying, file: file, line: line)
    XCTAssertEqual(env.ui.poll?.countdown, "0:30", file: file, line: line)
    // A re-delivered poll_open changes nothing: still one poll, focus kept.
    env.sendLive(Msg.event(pollOpen))
    env.paint()
    XCTAssertEqual(env.ui.poll?.id, "poll-1", file: file, line: line)
    XCTAssertEqual(env.ui.feed.filter { $0.id == pollOpen.id }.count, 1, file: file, line: line)
  }

  func test_R01_R11_whenThePollAppearsFocusMovesToTheFirstOption() {
    let env = StoreEnv().pollOpened()
    XCTAssertEqual(env.ui.poll?.id, "poll-1")
    XCTAssertEqual(env.ui.focus, optionA)
  }

  /// VOTE-001 (R-03): one press, one request, one counted vote; no other option once voted.
  func test_VOTE_001_tappingOptionBTwiceSendsExactlyOneVoteAndNoOtherOptionIsSentOnceVoted() {
    let env = StoreEnv().pollOpened()
    XCTAssertEqual(env.ui.poll?.voteStatus, "")
    env.activate(optionB)
    env.activate(optionB)
    XCTAssertEqual(env.ui.poll?.voteStatus, "Vote sent")
    env.http.lastVote().respond(201, accepted("option-b"))
    env.time.run()
    XCTAssertEqual(env.ui.poll?.voteStatus, "Voted")
    XCTAssertEqual(env.http.votePosts().count, 1)
    XCTAssertEqual(env.http.votePosts()[0].body, #"{"member_id":"member-a","option_id":"option-b"}"#)
    XCTAssertEqual(env.http.votePosts()[0].url, "http://vote.test:4100/polls/poll-1/votes")
    env.activate(optionA)
    XCTAssertEqual(env.http.votePosts().count, 1)
    XCTAssertEqual(env.ui.poll?.voteStatus, "Voted")
  }

  func test_theMemberComesFromTheSettings() {
    let env = StoreEnv(member: "member-z").pollOpened()
    env.activate(optionA)
    XCTAssertEqual(env.http.votePosts()[0].body, #"{"member_id":"member-z","option_id":"option-a"}"#)
  }

  /// VOTE-002 (R-03): the answer is lost; the retry uses the same key and ends on Voted.
  func test_VOTE_002_aLostAnswerIsRetriedWithTheSameIdempotencyKey() {
    let env = StoreEnv().pollOpened()
    env.activate(optionA)
    env.http.lastVote().failNetwork()
    env.time.run()
    XCTAssertEqual(env.ui.poll?.voteStatus, "Vote sent")
    env.time.advance(250)
    XCTAssertEqual(env.http.votePosts().count, 2)
    let keys = env.http.votePosts().map { $0.headers["Idempotency-Key"] }
    XCTAssertNotNil(keys[0])
    XCTAssertEqual(keys[0], keys[1])
    env.http.lastVote().respond(200, accepted("option-a"))
    env.time.run()
    XCTAssertEqual(env.ui.poll?.voteStatus, "Voted")
    XCTAssertFalse(env.states.contains { $0.poll?.voteStatus == "Could not send vote" })
  }

  /// VOTE-004 (R-13), not in android/core: a vote held until after the close
  /// gets 409 poll_closed; the member is told, and the final results stay.
  func test_VOTE_004_aVoteThatReachesVoteServiceAfterPollCloseIsNotCountedAndTheMemberIsTold() {
    let env = StoreEnv().pollOpened()
    env.activate(optionB)
    XCTAssertEqual(env.ui.poll?.voteStatus, "Vote sent")
    env.sendLive(Msg.event(pollClose))
    env.paint()
    XCTAssertEqual(env.ui.poll?.phase, .results)
    XCTAssertEqual(env.ui.poll?.selectable, false)
    env.http.lastVote().respond(409, #"{"error":"poll_closed"}"#)
    env.time.run()
    XCTAssertEqual(env.ui.poll?.voteStatus, "Poll closed: vote not counted")
    XCTAssertEqual(env.ui.poll?.options.map(\.count), [0, 0, 0])
    XCTAssertEqual(env.ui.poll?.options.filter(\.chosen).count, 0)
    XCTAssertFalse(env.states.contains { $0.poll?.voteStatus == "Voted" })
    XCTAssertEqual(env.http.votePosts().count, 1)
  }

  func test_R11_backOnAnOpenPollIsConsumedAndChangesNothingAndActivatingFeedListDoesNothing() {
    let env = StoreEnv().pollOpened()
    env.store.focusMoved(optionB)
    let before = env.ui
    XCTAssertTrue(env.store.back())
    XCTAssertEqual(env.ui, before)
    env.activate("feed-list")
    XCTAssertEqual(env.http.votePosts().count, 0)
  }

  func test_R11_backWithNoPollIsConsumedAndKeepsFocusOnFeedList() {
    let env = StoreEnv()
    env.connect()
    XCTAssertTrue(env.store.back())
    XCTAssertEqual(env.ui.focus, "feed-list")
  }

  /// FOCUS-001 (R-11): first option on open, poll-dismiss on close, feed-list after dismiss.
  func test_FOCUS_001_afterCloseFocusGoesToPollDismissAndDismissingHidesResultsAndFocusesFeedList() {
    let env = StoreEnv().pollOpened()
    XCTAssertEqual(env.ui.focus, optionA)
    env.store.focusMoved(optionB)
    XCTAssertTrue(env.store.back())
    XCTAssertEqual(env.ui.focus, optionB)
    env.sendLive(Msg.event(pollClose))
    env.paint()
    XCTAssertEqual(env.ui.poll?.phase, .results)
    XCTAssertEqual(env.ui.focus, "poll-dismiss")
    env.activate(optionA)  // a result row is not a button
    XCTAssertEqual(env.http.votePosts().count, 0)
    env.activate("poll-dismiss")
    XCTAssertNil(env.ui.poll)
    XCTAssertEqual(env.ui.focus, "feed-list")
    XCTAssertTrue(env.states.allSatisfy { !$0.focus.isEmpty })
  }

  func test_R11_backWhileTheResultsShowDismissesThemAndFocusesFeedList() {
    let env = StoreEnv().pollOpened()
    env.sendLive(Msg.event(pollClose))
    env.paint()
    XCTAssertTrue(env.store.back())
    XCTAssertNil(env.ui.poll)
    XCTAssertEqual(env.ui.focus, "feed-list")
  }

  func test_R11_focusMovedByTheMemberIsKeptAndTheCloseStillMovesItToPollDismiss() {
    let env = StoreEnv().pollOpened()
    env.store.focusMoved(optionB)
    XCTAssertEqual(env.ui.focus, optionB)
    let count = env.states.count
    env.store.focusMoved(optionB)  // the same focus again publishes nothing
    XCTAssertEqual(env.states.count, count)
    env.sendLive(Msg.event(pollClose))
    env.paint()
    XCTAssertEqual(env.ui.focus, "poll-dismiss")
  }

  func test_R11_focusOnFeedListWhenThePollClosesStillMovesToPollDismiss() {
    let env = StoreEnv().pollOpened()
    env.store.focusMoved("feed-list")
    XCTAssertEqual(env.ui.focus, "feed-list")
    env.sendLive(Msg.event(pollClose))
    env.paint()
    XCTAssertEqual(env.ui.focus, "poll-dismiss")
  }

  /// FLAG-001 (R-06): the kill switch hides the poll at once, keeps focus and blocks votes.
  func test_FLAG_001_theKillSwitchHidesThePanelMovesFocusToFeedListAndBlocksVotes() {
    let env = StoreEnv().pollOpened()
    env.sendLive(Msg.event(flagOff(3)))
    env.paint()
    XCTAssertNil(env.ui.poll)
    XCTAssertEqual(env.ui.focus, "feed-list")
    env.activate(optionA)
    XCTAssertEqual(env.http.votePosts().count, 0)
    env.sendLive(Msg.event(event(4, "poll_close", ["poll_id": "poll-1"], at: 30000)))
    env.paint()
    XCTAssertNil(env.ui.poll)  // still off: no results either
  }

  func test_R06_theKillSwitchStopsAScheduledVoteRetry() {
    let env = StoreEnv().pollOpened()
    env.activate(optionA)
    env.http.lastVote().failNetwork()
    env.time.run()
    XCTAssertTrue(env.time.delays.contains(250))
    env.sendLive(Msg.event(flagOff(3)))
    env.paint()
    env.time.advance(10_000)
    XCTAssertEqual(env.http.votePosts().count, 1)
  }

  func test_liveTalliesFromVoteServiceShowAsCounts() {
    let env = StoreEnv().pollOpened()
    env.voteSocket().send(VoteMsg.tally("poll-1", ["option-a": 2, "option-c": 1], 3))
    XCTAssertEqual(env.ui.poll?.options.map(\.count), [2, 0, 1])
  }

  func test_connectionBanner_downUntilBothSocketsAreUpAndAgainWhileOneReconnects() {
    let env = StoreEnv()
    XCTAssertTrue(env.ui.connectionDown)
    env.connect()
    XCTAssertFalse(env.ui.connectionDown)
    env.voteSocket().drop(1006)
    XCTAssertTrue(env.ui.connectionDown)
    env.time.advance(250)
    env.voteSocket().send(VoteMsg.tallySnapshot())
    XCTAssertFalse(env.ui.connectionDown)
  }

  func test_R02_theBannerGoesInTheSameStateThatPaintsTheFirstSnapshot() throws {
    let env = StoreEnv()
    env.store.start()
    env.time.run()
    env.voteSocket().send(VoteMsg.tallySnapshot())
    env.liveSocket().send(Msg.snapshot())
    env.paint()
    let firstWithMatch = try XCTUnwrap(env.states.first { $0.match != nil })
    XCTAssertFalse(firstWithMatch.connectionDown)
  }

  func test_announcer_goalsAndAPollOpeningAreAnnouncedASnapshotIsNot() {
    let env = StoreEnv()
    env.connect(snapshotJson(adActive: false))
    XCTAssertEqual(env.ui.announcement, "")
    env.sendLive(Msg.event(goal(1, "away", "K. Ostrander")))
    env.paint()
    XCTAssertEqual(
      env.ui.announcement,
      "Goal for Ironvale Foxes, K. Ostrander. Lumen Bay Lanterns 1, Ironvale Foxes 1."
    )
    env.sendLive(Msg.event(goal(2, "home")))
    env.paint()
    XCTAssertEqual(env.ui.announcement, "Goal for Lumen Bay Lanterns. Lumen Bay Lanterns 2, Ironvale Foxes 1.")
    env.sendLive(Msg.event(event(3, "poll_open", ["poll_id": "poll-1"])))
    env.paint()
    XCTAssertEqual(env.ui.announcement, "Poll open: Who will score next?")
  }

  /// SYNC-003 (R-02, R-04): a goal already in the snapshot or a duplicated goal
  /// is not announced again, and changes the score and the feed once.
  func test_SYNC_003_aGoalInTheSnapshotOrADuplicateGoalIsNotAnnouncedAgain() {
    let env = StoreEnv()
    env.connect(snapshotJson(home: 1, adActive: false))
    XCTAssertEqual(env.ui.announcement, "")
    env.sendLive(Msg.event(goal(1, "home")))
    env.paint()
    let first = env.ui.announcement
    XCTAssertFalse(first.isEmpty)
    let published = env.states.count
    env.sendLive(Msg.event(goal(1, "home")))
    env.paint()
    XCTAssertEqual(env.ui.announcement, first)
    XCTAssertEqual(env.states.count, published)
    XCTAssertEqual(env.ui.match?.homeScore, 2)
    XCTAssertEqual(env.ui.feed.filter { $0.id == "evt-0001" }.count, 1)
  }

  /// VOTE-005 (R-01): a poll that opens during the ad stays hidden until the ad
  /// ends, then appears with focus on its first option and is announced.
  func test_VOTE_005_aPollThatOpensDuringAnAdBreakStaysHiddenUntilTheAdEnds() {
    let env = StoreEnv()
    env.connect()
    env.sendLive(Msg.event(event(1, "poll_open", ["poll_id": "poll-1"])))
    env.paint()
    XCTAssertNil(env.ui.poll)
    XCTAssertTrue(env.ui.adVisible)
    XCTAssertEqual(env.ui.playerState, playerAd)
    env.sendLive(Msg.event(event(2, "ad_break_end")))
    env.paint()
    XCTAssertFalse(env.ui.adVisible)
    XCTAssertEqual(env.ui.poll?.id, "poll-1")
    XCTAssertEqual(env.ui.announcement, "Poll open: Who will score next?")
    XCTAssertEqual(env.ui.focus, optionA)
    XCTAssertTrue(env.states.allSatisfy { !($0.adVisible && $0.poll != nil) })
  }

  func test_R05_theCountdownFollowsGetTime_manualModeFrozenBetweenSamples() {
    let env = StoreEnv().pollOpened()
    XCTAssertEqual(env.ui.poll?.countdown, "0:30")
    env.http.timeBody = #"{"virtual_ms":2000,"running":false,"mode":"manual"}"#
    env.mono += 5000
    env.time.advance(MatchStore.timeSyncMs)
    XCTAssertEqual(env.ui.poll?.countdown, "0:28")
  }

  /// Phase 7B: the debug hook testhook-clock shows this, so a UI test can wait until the app has the current time.
  func test_R07_serverNowIsTheTimeTheStoreDrawsWith() {
    let env = StoreEnv().pollOpened()
    XCTAssertEqual(env.store.serverNowMs, 0)
    env.http.timeBody = #"{"virtual_ms":2000,"running":false,"mode":"manual"}"#
    env.time.advance(MatchStore.timeSyncMs)
    XCTAssertEqual(env.store.serverNowMs, 2000)
  }

  func test_R05_realtimeModeCountsDownBetweenSamplesWithTheMonotonicClock() {
    let env = StoreEnv().pollOpened()
    env.http.timeBody = #"{"virtual_ms":0,"running":true,"mode":"realtime"}"#
    env.time.advance(MatchStore.timeSyncMs)
    env.mono += 3000
    env.time.advance(MatchStore.countdownTickMs)
    XCTAssertEqual(env.ui.poll?.countdown, "0:27")
    XCTAssertEqual(MatchStore.timeSyncMs, 1000)
    XCTAssertEqual(MatchStore.countdownTickMs, 250)
  }

  func test_aFailedGetTimeIsTriedAgainLater() {
    let env = StoreEnv().pollOpened()
    let before = env.http.count(endingWith: "/time")
    env.http.timeBody = #"{"nonsense":true}"#
    env.time.advance(MatchStore.timeSyncMs)
    env.time.advance(MatchStore.timeSyncMs)
    XCTAssertEqual(env.http.count(endingWith: "/time"), before + 2)
  }

  func test_R01_aPollOpenForAPollWithNoConfigFetchesTheConfigsAgain() {
    let env = StoreEnv(polls: pollsJson())
    env.connect()
    env.http.pollsBody = pollsJson(poll1)
    env.sendLive(Msg.event(adBreakEnd))
    env.liveSocket().send(Msg.event(pollOpen))
    env.time.run()
    env.paint()
    XCTAssertEqual(env.ui.poll?.id, "poll-1")
    XCTAssertEqual(env.http.count(endingWith: "/polls"), 2)
  }

  func test_R01_aFailedConfigFetchForANewPollIsAskedAgainWithTheNextBatch() {
    let env = StoreEnv(polls: pollsJson())
    env.connect()
    env.http.pollsStatus = 503
    env.sendLive(Msg.event(adBreakEnd), Msg.event(pollOpen))
    env.paint()
    env.time.run()
    XCTAssertNil(env.ui.poll)
    env.http.pollsStatus = 200
    env.http.pollsBody = pollsJson(poll1)
    env.sendLive(Msg.event(goal(3, "home")))
    env.paint()
    env.time.run()
    XCTAssertEqual(env.ui.poll?.id, "poll-1")
  }

  func test_R02_aNewRun4001DropsVotesAndDismissalsSoAPollWithTheSameIdStartsFresh() {
    let env = StoreEnv().pollOpened()
    env.activate(optionA)
    env.http.lastVote().respond(201, accepted("option-a"))
    env.time.run()
    env.liveSocket().drop(LiveClient.closeNewRun)
    env.time.run()
    env.sendLive(Msg.snapshot(snapshotJson(run: 2)), Msg.event(adBreakEnd), Msg.event(pollOpen))
    env.paint()
    XCTAssertEqual(env.ui.poll?.voteStatus, "")
    env.activate(optionA)
    XCTAssertEqual(env.http.votePosts().count, 2)
    let keys = env.http.votePosts().map { $0.headers["Idempotency-Key"] }
    XCTAssertNotEqual(keys[0], keys[1])
  }

  /// SYNC-001 (R-02): joining mid-match shows the snapshot's state, an empty feed, nothing announced.
  func test_SYNC_001_joiningMidMatchShowsTheSnapshotStateWithAnEmptyFeedAndNothingAnnounced() {
    let env = StoreEnv()
    env.connect(snapshotJson(lastSeq: 4, period: "half_time", home: 1, away: 0))
    XCTAssertFalse(env.ui.connectionDown)
    XCTAssertEqual(env.ui.match?.homeScore, 1)
    XCTAssertEqual(env.ui.match?.awayScore, 0)
    XCTAssertEqual(env.ui.match?.period, "Half time")
    XCTAssertEqual(env.ui.match?.clock, "45:00")
    XCTAssertEqual(env.ui.playerState, playerAd)
    XCTAssertTrue(env.ui.adVisible)
    XCTAssertEqual(env.ui.feed, [])
    XCTAssertEqual(env.ui.announcement, "")
  }

  func test_stopClosesBothSocketsAndEveryTimerIncludingAScheduledVoteRetry() {
    let env = StoreEnv().pollOpened()
    env.activate(optionA)
    env.http.lastVote().failNetwork()
    env.time.run()
    env.store.stop()
    XCTAssertTrue(env.liveSocket().closedByClient)
    XCTAssertTrue(env.voteSocket().closedByClient)
    XCTAssertEqual(env.time.pending, 0)
    env.time.advance(60_000)
    XCTAssertEqual(env.http.votePosts().count, 1)
  }

  func test_startTwiceOpensEachSocketOnce() {
    let env = StoreEnv()
    env.store.start()
    env.store.start()
    env.time.run()
    XCTAssertEqual(env.transport.sockets.count, 2)
  }

  // Swift only: a GET /time answer that arrives after stop is dropped and
  // schedules nothing (Kotlin cancels the coroutine; here the answer is ignored).
  func test_aTimeAnswerThatArrivesAfterStopIsIgnored() {
    let env = StoreEnv()
    env.store.start()
    env.store.stop()
    env.time.run()
    XCTAssertEqual(env.time.pending, 0)
    XCTAssertEqual(env.http.count(endingWith: "/time"), 1)
  }
}

// MARK: overlay v2 flips (R-07, R-06; docs/adr/0015; port of android/core MatchStoreTest)

private func overlayFlip(_ seq: Int, _ on: Bool) -> String {
  Msg.event(event(seq, "flag_change", ["name": .string(overlayV2Flag), "enabled": .bool(on)]))
}

private func withoutVersion(_ ui: UiState) -> UiState {
  var copy = ui
  copy.overlayVersion = 1
  return copy
}

final class MatchStoreOverlayTests: XCTestCase {
  func test_R07_R06_overlayV2FlipsMidAdBreakAndMidPollKeepTheAdThePollFocusAndTheAnnouncer() {
    let env = StoreEnv()
    env.connect(snapshotJson(flags: ["polls.enabled": true, overlayV2Flag: false]))
    XCTAssertEqual(env.ui.overlayVersion, 1)
    let start = env.ui

    // PARITY-001 seq 1: v1 -> v2 mid ad break. Only the version changes.
    env.sendLive(overlayFlip(1, true))
    env.paint()
    XCTAssertEqual(env.ui.overlayVersion, 2)
    XCTAssertEqual(withoutVersion(env.ui), start)

    // seq 2: the kill switch: exactly the state before the first flip.
    env.sendLive(overlayFlip(2, false))
    env.paint()
    XCTAssertEqual(env.ui, start)

    // seq 3 and 4, same tick: the ad ends and the poll waiting behind it opens.
    env.sendLive(
      Msg.event(event(3, "ad_break_end")),
      Msg.event(event(4, "poll_open", ["poll_id": "poll-1"])))
    env.paint()
    XCTAssertEqual(env.ui.focus, optionA)
    XCTAssertEqual(env.ui.announcement, "Poll open: Who will score next?")
    let open = env.ui

    // seq 5: v1 -> v2 with the poll open and focused.
    env.sendLive(overlayFlip(5, true))
    env.paint()
    XCTAssertEqual(withoutVersion(env.ui), open)

    XCTAssertFalse(env.states.contains { $0.adVisible && $0.poll != nil })
    var focuses: [String] = []
    for s in env.states where focuses.last != s.focus { focuses.append(s.focus) }
    XCTAssertEqual(focuses, [FocusPlan.fallback, optionA], "focus moved exactly once")
    var announcements: [String] = []
    for s in env.states where announcements.last != s.announcement { announcements.append(s.announcement) }
    XCTAssertEqual(announcements, ["", "Poll open: Who will score next?"], "announced once")
    XCTAssertTrue(env.http.votePosts().isEmpty, "a flip sends no vote")
  }

  func test_R07_aVoteInFlightSurvivesAFlip() {
    let env = StoreEnv().pollOpened()
    env.store.activate(optionB)
    env.paint()
    let sending = env.ui
    XCTAssertEqual(sending.poll?.voteStatus, "Vote sent")
    env.sendLive(overlayFlip(3, true))
    env.paint()
    XCTAssertEqual(env.ui.overlayVersion, 2)
    XCTAssertEqual(withoutVersion(env.ui), sending, "the same screen, the vote still in flight")
    env.time.run()
    env.paint()
    XCTAssertEqual(env.http.votePosts().count, 1, "one vote request, never a second")
  }
}

// MARK: two messages of one tick split by a frame (the intermittent iOS VOTE-003 [a] run)

final class MatchStoreTickSplitTests: XCTestCase {
  private func shown(_ ui: UiState) -> String {
    switch (ui.adVisible, ui.poll != nil) {
    case (true, true): "ad+poll"
    case (true, false): "ad"
    case (false, true): "poll"
    case (false, false): "-"
    }
  }

  /// The socket delivers each message in its own callback; when a display frame
  /// comes between ad_break_end and poll_open (same tick, seq 1 and 2), the store
  /// publishes the frame in between: no ad, no poll yet. R-01 allows that for one
  /// frame ("within one frame of ad-overlay being hidden"), never both together.
  func test_R01_aFrameBetweenTheTwoMessagesOfOneTickPublishesOneStateWithNeither() {
    let env = StoreEnv()
    env.connect()
    let from = env.states.count
    env.sendLive(Msg.event(adBreakEnd))
    env.paint()
    env.sendLive(Msg.event(pollOpen))
    env.paint()
    XCTAssertEqual(env.states[from...].map(shown), ["-", "poll"])
    XCTAssertEqual(env.ui.focus, "poll-option--option-a", "focus still follows the poll")
  }

  /// Both messages before the frame: one state, the poll in the frame the ad ends.
  func test_R01_bothMessagesOfOneTickBeforeTheFramePublishOneStateWithThePoll() {
    let env = StoreEnv()
    env.connect()
    let from = env.states.count
    env.sendLive(Msg.event(adBreakEnd), Msg.event(pollOpen))
    env.paint()
    XCTAssertEqual(env.states[from...].map(shown), ["poll"])
  }
}
