import XCTest

@testable import MatchdayCore

private func game(_ events: LiveEvent...) -> GameState {
  var state = reduceGame(.initial, .applyPollConfigs([poll1]))
  state = reduceGame(state, .applySnapshot(snapshot(), reset: false))
  return reduceGame(state, .applyEvents(events))
}

private func input(
  game: GameState = game(adBreakEnd, pollOpen),
  tallies: TallyState = [:],
  votes: [String: VoteStatus] = [:],
  dismissed: Set<String> = [],
  liveStatus: ConnectionStatus = .connected,
  voteStatus: ConnectionStatus = .connected,
  serverNowMs: Int? = 2000
) -> ViewInput {
  ViewInput(
    game: game,
    tallies: tallies,
    votes: votes,
    dismissed: dismissed,
    liveStatus: liveStatus,
    voteStatus: voteStatus,
    serverNowMs: serverNowMs
  )
}

/// Port of android/core UiStateTest: what the screen shows.
final class UiStateTests: XCTestCase {
  // MARK: poll panel visibility (R-01, R-06)

  func test_visibleWhenThePollIsOpenNoAdBreakFlagOnAndTheConfigKnown() {
    XCTAssertTrue(isPollPanelVisible(game(adBreakEnd, pollOpen), dismissed: []))
  }

  func test_R01_neverVisibleDuringAnAdBreakEvenWithThePollOpen() {
    let duringAd = game(pollOpen)  // ad break still active
    XCTAssertEqual(duringAd.polls["poll-1"]?.phase, .open)
    XCTAssertFalse(isPollPanelVisible(duringAd, dismissed: []))
  }

  func test_R06_theKillSwitchHidesItWhileAFlagThatIsNotOffKeepsIt() {
    XCTAssertFalse(isPollPanelVisible(game(adBreakEnd, pollOpen, flagOff(3)), dismissed: []))
    var noFlags = game(adBreakEnd, pollOpen)
    noFlags.flags = [:]
    XCTAssertTrue(isPollPanelVisible(noFlags, dismissed: []))
  }

  func test_R01_hiddenWhileThePollConfigurationIsUnknown() {
    var state = reduceGame(.initial, .applySnapshot(snapshot(), reset: false))
    state = reduceGame(state, .applyEvents([adBreakEnd, pollOpen]))
    XCTAssertFalse(isPollPanelVisible(state, dismissed: []))
  }

  func test_aClosedPollShowsResultsUntilDismissed() {
    let closed = game(adBreakEnd, pollOpen, pollClose)
    XCTAssertTrue(isPollPanelVisible(closed, dismissed: []))
    XCTAssertFalse(isPollPanelVisible(closed, dismissed: ["poll-1"]))
  }

  func test_noPollAPollWithoutRuntimeOrAPollNotOpenYetShowsNothing() {
    XCTAssertFalse(isPollPanelVisible(game(adBreakEnd), dismissed: []))
    var noRuntime = game(adBreakEnd)
    noRuntime.currentPollId = "poll-1"
    XCTAssertFalse(isPollPanelVisible(noRuntime, dismissed: []))
    let notOpen = reduceGame(
      game(adBreakEnd),
      .applySnapshot(
        snapshot(snapshotJson(adActive: false, poll: pollJson(question: "Q", state: "none"))), reset: false)
    )
    XCTAssertFalse(isPollPanelVisible(notOpen, dismissed: []))
  }

  // MARK: buildUiState

  func test_scoreBarClockPeriodPlayerStateFeed() {
    let ui = buildUiState(input(game: game(adBreakEnd)))
    XCTAssertEqual(
      ui.match,
      MatchView(
        homeName: "Lumen Bay Lanterns",
        awayName: "Ironvale Foxes",
        homeShort: "LBL",
        awayShort: "IVF",
        homeScore: 1,
        awayScore: 0,
        clock: "45:00",
        period: "Half time"
      )
    )
    XCTAssertEqual(ui.playerState, playerPlaying)
    XCTAssertFalse(ui.adVisible)
    XCTAssertEqual(ui.feed.map(\.id), ["evt-0001"])
    XCTAssertNil(ui.poll)
  }

  func test_R01_duringAnAdBreakPlayerAdAdOverlayOnNoPoll() {
    let ui = buildUiState(input(game: game(pollOpen)))
    XCTAssertEqual(ui.playerState, playerAd)
    XCTAssertTrue(ui.adVisible)
    XCTAssertNil(ui.poll)
  }

  func test_noMatchYetBeforeTheFirstSnapshot() {
    XCTAssertNil(buildUiState(input(game: .initial)).match)
  }

  func test_R05_anOpenPollCountdownByTheServerClockLiveCountsAndPercentages() throws {
    let ui = buildUiState(
      input(
        tallies: [
          "poll-1": PollTally(
            pollId: "poll-1",
            state: "open",
            counts: ["option-a": 1, "option-b": 3],
            total: 4,
            version: 4
          )
        ],
        serverNowMs: 2000
      )
    )
    let poll = try XCTUnwrap(ui.poll)
    XCTAssertEqual(poll.id, "poll-1")
    XCTAssertEqual(poll.question, "Who will score next?")
    XCTAssertEqual(poll.phase, .open)
    XCTAssertEqual(poll.countdown, "0:28")
    XCTAssertEqual(poll.total, 4)
    XCTAssertTrue(poll.selectable)
    XCTAssertEqual(poll.voteStatus, "")
    XCTAssertEqual(
      poll.options,
      [
        PollOptionView(id: "option-a", label: "Lumen Bay Lanterns", count: 1, percent: 25, chosen: false),
        PollOptionView(id: "option-b", label: "Ironvale Foxes", count: 3, percent: 75, chosen: false),
        PollOptionView(id: "option-c", label: "No more goals", count: 0, percent: 0, chosen: false),
      ]
    )
  }

  func test_percentagesRoundHalfUp() throws {
    let tally = PollTally(
      pollId: "poll-1", state: "open", counts: ["option-a": 1, "option-b": 7], total: 8, version: 1)
    let poll = try XCTUnwrap(buildUiState(input(tallies: ["poll-1": tally])).poll)
    XCTAssertEqual(poll.options.map(\.percent), [13, 88, 0])  // 12.5 -> 13, 87.5 -> 88 (Math.round)
  }

  func test_voteStatusTextAndTheChosenOption() throws {
    let sending = buildUiState(input(votes: ["poll-1": .sending(optionId: "option-b", attempt: 1)]))
    XCTAssertEqual(sending.poll?.voteStatus, "Vote sent")
    XCTAssertEqual(sending.poll?.options.filter(\.chosen).map(\.id), ["option-b"])
    let voted = buildUiState(input(votes: ["poll-1": .voted(optionId: "option-c")]))
    XCTAssertEqual(voted.poll?.options.filter(\.chosen).map(\.id), ["option-c"])
    let already = buildUiState(input(votes: ["poll-1": .alreadyVoted(optionId: "option-a")]))
    XCTAssertEqual(already.poll?.voteStatus, "Already voted: Lumen Bay Lanterns")
    let closedOut = buildUiState(input(votes: ["poll-1": .pollClosed(optionId: "option-a")]))
    XCTAssertTrue(try XCTUnwrap(closedOut.poll).options.allSatisfy { !$0.chosen })
    let unknownLabel = buildUiState(input(votes: ["poll-1": .alreadyVoted(optionId: "option-z")]))
    XCTAssertEqual(unknownLabel.poll?.voteStatus, "Already voted: option-z")
  }

  func test_resultsAfterClosePhaseResultsNotSelectableCountdownClosed() throws {
    let poll = try XCTUnwrap(buildUiState(input(game: game(adBreakEnd, pollOpen, pollClose))).poll)
    XCTAssertEqual(poll.phase, .results)
    XCTAssertFalse(poll.selectable)
    XCTAssertEqual(poll.countdown, "Closed")
  }

  func test_connectionBannerWhenEitherSocketIsDown() {
    XCTAssertFalse(buildUiState(input()).connectionDown)
    XCTAssertTrue(buildUiState(input(liveStatus: .reconnecting)).connectionDown)
    XCTAssertTrue(buildUiState(input(voteStatus: .connecting)).connectionDown)
  }

  func test_theDefaultUiStateIsTheScreenBeforeAnyConnection_bannerOnFocusOnFeedList() {
    let ui = UiState()
    XCTAssertTrue(ui.connectionDown)
    XCTAssertEqual(ui.focus, ElementIds.feedList)
  }
}
