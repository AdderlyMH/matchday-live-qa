import XCTest

@testable import MatchdayCore

private func fromSnapshot(_ s: Snapshot = snapshot()) -> GameState {
  reduceGame(.initial, .applySnapshot(s, reset: false))
}

private func apply(_ state: GameState, _ events: LiveEvent...) -> GameState {
  reduceGame(state, .applyEvents(events))
}

private func withConfigs(_ state: GameState = .initial) -> GameState {
  reduceGame(state, .applyPollConfigs([poll1]))
}

private let poll1Config = PollConfig(
  id: poll1.id,
  question: poll1.question,
  options: poll1.options,
  durationMs: poll1.durationMs
)

/// Port of android/core GameStateTest: the pure reducer.
final class GameStateTests: XCTestCase {
  // MARK: snapshot

  func test_R02_aSnapshotSetsMatchAdBreakPollFlagsRunAndTheAppliedSeq() {
    let state = fromSnapshot(
      snapshot(
        snapshotJson(
          run: 3,
          virtualMs: 12000,
          lastSeq: 7,
          adActive: false,
          poll: pollJson(state: "open", openedAtMs: 10000, closesAtMs: 40000)
        )
      )
    )
    XCTAssertEqual(state.run, 3)
    XCTAssertEqual(state.appliedSeq, 7)
    XCTAssertEqual(state.serverTimeMs, 12000)
    XCTAssertEqual(state.adBreakActive, false)
    XCTAssertEqual(state.currentPollId, "poll-1")
    XCTAssertEqual(state.polls, ["poll-1": PollRuntime(phase: .open, openedAtMs: 10000, closesAtMs: 40000)])
    XCTAssertEqual(state.flags, ["polls.enabled": true])
    XCTAssertEqual(state.feed, [])
    XCTAssertEqual(state.match?.score, Score(home: 1, away: 0))
    XCTAssertEqual(state.match?.period, "half_time")
    // The snapshot's poll gives a config too (duration from its open and close times).
    XCTAssertEqual(state.pollConfigs["poll-1"], poll1Config)
  }

  func test_aClosedPollInTheSnapshotIsClosedAndNoPollMeansNoCurrentPoll() {
    let closed = fromSnapshot(
      snapshot(snapshotJson(poll: pollJson(question: "Q", state: "closed", openedAtMs: 0, closesAtMs: 9000)))
    )
    XCTAssertEqual(closed.polls["poll-1"], PollRuntime(phase: .closed, openedAtMs: 0, closesAtMs: 9000))
    XCTAssertNotNil(closed.pollConfigs["poll-1"])
    XCTAssertNil(closed.pollConfigs["poll-1"]?.durationMs)
    XCTAssertNil(fromSnapshot().currentPollId)
    let notOpen = fromSnapshot(snapshot(snapshotJson(poll: pollJson(state: "none"))))
    XCTAssertEqual(notOpen.polls["poll-1"]?.phase, .notOpen)
    let openNoTimes = fromSnapshot(snapshot(snapshotJson(poll: pollJson(state: "open", openedAtMs: 5))))
    XCTAssertNil(openNoTimes.pollConfigs["poll-1"]?.durationMs)
    let noQuestion = fromSnapshot(snapshot(snapshotJson(poll: pollJson(question: nil, state: "open"))))
    XCTAssertNil(noQuestion.pollConfigs["poll-1"])
  }

  func test_R02_aSnapshotReplacesStateButKeepsPollConfigsFetchedForThisConnection() {
    let state = reduceGame(withConfigs(), .applySnapshot(snapshot(), reset: false))
    XCTAssertEqual(state.pollConfigs["poll-1"], poll1Config)
  }

  func test_R02_aPlainSnapshotOfTheSameRunKeepsTheFeedAndAResetDropsEverything() {
    var state = apply(fromSnapshot(), adBreakEnd)
    XCTAssertEqual(state.feed.count, 1)
    state = reduceGame(state, .applySnapshot(snapshot(snapshotJson(lastSeq: 1)), reset: false))
    XCTAssertEqual(state.feed.count, 1)
    state = reduceGame(state, .applySnapshot(snapshot(), reset: true))
    XCTAssertEqual(state.feed, [])
    XCTAssertEqual(state.appliedSeq, 0)
  }

  func test_R02_aSnapshotFromAnotherRunDropsTheFeedAndPerPollState() {
    var state = apply(withConfigs(fromSnapshot()), adBreakEnd, pollOpen)
    state = reduceGame(state, .applySnapshot(snapshot(snapshotJson(run: 2)), reset: false))
    XCTAssertEqual(state.feed, [])
    XCTAssertEqual(state.polls, [:])
    XCTAssertNil(state.currentPollId)
    XCTAssertEqual(state.run, 2)
  }

  // MARK: events

  func test_R01_adBreakEndThenPollOpenInOneBatchNoAdPollOpenFeedNewestFirst() {
    let state = apply(withConfigs(fromSnapshot()), adBreakEnd, pollOpen)
    XCTAssertFalse(state.adBreakActive)
    XCTAssertEqual(state.currentPollId, "poll-1")
    XCTAssertEqual(state.polls["poll-1"], PollRuntime(phase: .open, openedAtMs: 0, closesAtMs: 30000))
    XCTAssertEqual(state.appliedSeq, 2)
    XCTAssertEqual(state.feed.map(\.id), ["evt-0002", "evt-0001"])
    XCTAssertEqual(state.feed.map(\.kind), [.pollOpen, .adBreakEnd])
    XCTAssertEqual(state.feed.map(\.text), ["Poll open: Who will score next?", "Back to the match"])
  }

  func test_R04_anEventAtOrBelowTheAppliedSeqIsIgnored_noDoubleGoal() {
    let g = goal(1, "home")
    let once = apply(fromSnapshot(), g)
    let twice = apply(once, g)
    XCTAssertEqual(twice, once)
    XCTAssertEqual(twice.match?.score, Score(home: 2, away: 0))
  }

  func test_R04_theSameEventIdWithANewSeqIsShownOnceInTheFeed() {
    let once = apply(fromSnapshot(), adBreakEnd)
    var again = event(2, "ad_break_end")
    again.id = adBreakEnd.id
    XCTAssertEqual(apply(once, again).feed.map(\.id), [adBreakEnd.id])
  }

  func test_goalScoreFeedTextWithScorerAndScoreLine() {
    let state = apply(fromSnapshot(), goal(1, "away", "K. Ostrander"), goal(2, "home"))
    XCTAssertEqual(state.match?.score, Score(home: 2, away: 1))
    XCTAssertEqual(
      state.feed.map(\.text),
      ["Goal: Lumen Bay Lanterns. 2–1", "Goal: Ironvale Foxes (K. Ostrander). 1–1"]
    )
  }

  func test_matchStartHalfTimeMatchResumeAndMatchEndMoveThePeriodAndTheMatchClock() {
    var state = fromSnapshot(snapshot(snapshotJson(period: "pre_match", matchClockMs: 0)))
    state = apply(state, event(1, "match_start", at: 1000))
    XCTAssertEqual(state.match?.period, "first_half")
    XCTAssertEqual(matchClockMs(state, 61_000), 60_000)
    state = apply(state, event(2, "half_time", at: 2_701_000))
    XCTAssertEqual(state.match?.period, "half_time")
    XCTAssertEqual(matchClockMs(state, 3_000_000), 2_700_000)
    state = apply(state, event(3, "match_resume", at: 3_601_000))
    XCTAssertEqual(state.match?.period, "second_half")
    XCTAssertEqual(matchClockMs(state, 3_602_000), 2_701_000)
    state = apply(state, event(4, "match_end", at: 6_301_000))
    XCTAssertEqual(state.match?.period, "full_time")
    XCTAssertEqual(matchClockMs(state, 9_999_999), 5_400_000)
    XCTAssertEqual(state.feed.map(\.kind), [.fullTime, .halfTime, .kickOff])
    XCTAssertEqual(state.feed.map(\.text), ["Full time", "Half time", "Kick-off"])
  }

  func test_adBreakStartAndAdBreakEnd() {
    var state = fromSnapshot(snapshot(snapshotJson(adActive: false)))
    state = apply(state, event(1, "ad_break_start", at: 5))
    XCTAssertTrue(state.adBreakActive)
    XCTAssertEqual(state.feed[0], FeedItem(id: "evt-0001", seq: 1, at: 5, kind: .adBreakStart, text: "Ad break"))
    state = apply(state, event(2, "ad_break_end", at: 9))
    XCTAssertFalse(state.adBreakActive)
  }

  func test_pollCloseClosesThePollAtItsTimeAndAddsAFeedItem() {
    let state = apply(withConfigs(fromSnapshot()), adBreakEnd, pollOpen, pollClose)
    XCTAssertEqual(state.polls["poll-1"], PollRuntime(phase: .closed, openedAtMs: 0, closesAtMs: 30000))
    XCTAssertEqual(state.feed[0].kind, .pollClose)
    XCTAssertEqual(state.feed[0].text, "Poll closed: Who will score next?")
  }

  func test_R04_aPollOpenAfterThePollClosedDoesNotReopenItAndASecondCloseChangesNothing() {
    let closed = apply(withConfigs(fromSnapshot()), adBreakEnd, pollOpen, pollClose)
    let again = apply(closed, event(4, "poll_open", ["poll_id": "poll-1"], at: 31000))
    XCTAssertEqual(again.polls["poll-1"]?.phase, .closed)
    XCTAssertEqual(again.appliedSeq, 4)
    let reopenedWhileOpen = apply(
      withConfigs(fromSnapshot()),
      pollOpen,
      event(3, "poll_open", ["poll_id": "poll-1"], at: 7)
    )
    XCTAssertEqual(reopenedWhileOpen.polls["poll-1"], PollRuntime(phase: .open, openedAtMs: 0, closesAtMs: 30000))
    let closedTwice = apply(closed, event(4, "poll_close", ["poll_id": "poll-1"], at: 40000))
    XCTAssertEqual(closedTwice.polls["poll-1"]?.closesAtMs, 30000)
    XCTAssertEqual(closedTwice.feed, closed.feed)
  }

  func test_R01_pollOpenBeforeItsConfigIsKnownOpenWithNoCloseTimeFilledInWhenConfigsArrive() {
    var state = apply(fromSnapshot(), adBreakEnd, pollOpen)
    XCTAssertEqual(state.polls["poll-1"], PollRuntime(phase: .open, openedAtMs: 0, closesAtMs: nil))
    XCTAssertEqual(state.feed[0].text, "Poll open")
    state = withConfigs(state)
    XCTAssertEqual(state.polls["poll-1"]?.closesAtMs, 30000)
  }

  func test_configsNeverChangeAClosedPollOrAnOpenPollThatAlreadyHasACloseTime() {
    let closed = apply(fromSnapshot(), pollOpen, pollClose)
    XCTAssertEqual(
      withConfigs(closed).polls["poll-1"],
      PollRuntime(phase: .closed, openedAtMs: 0, closesAtMs: 30000)
    )
    let known = fromSnapshot(snapshot(snapshotJson(poll: pollJson(state: "open", openedAtMs: 0, closesAtMs: 5000))))
    XCTAssertEqual(withConfigs(known).polls["poll-1"]?.closesAtMs, 5000)
    let noOpenTime = fromSnapshot(snapshot(snapshotJson(poll: pollJson(state: "open"))))
    XCTAssertNotNil(withConfigs(noOpenTime).polls["poll-1"])
    XCTAssertNil(withConfigs(noOpenTime).polls["poll-1"]?.closesAtMs)
  }

  func test_pollCloseForAPollNeverSeenOpenStillRecordsItClosed() {
    let state = apply(fromSnapshot(), pollClose)
    XCTAssertEqual(state.polls["poll-1"], PollRuntime(phase: .closed, openedAtMs: nil, closesAtMs: 30000))
    XCTAssertEqual(state.feed[0].text, "Poll closed")
  }

  func test_R06_flagChangeSetsTheFlag() {
    let state = apply(fromSnapshot(), flagOff(1))
    XCTAssertEqual(state.flags["polls.enabled"], false)
    XCTAssertEqual(state.feed, [])
  }

  func test_R08_unknownEventTypesAndBadPayloadsAreIgnoredButTheirSeqIsApplied() {
    let before = fromSnapshot()
    let state = apply(before, event(1, "var_check", ["minute": 12]), event(2, "goal", ["team": "x"]))
    XCTAssertEqual(state.appliedSeq, 2)
    XCTAssertEqual(state.match, before.match)
    XCTAssertEqual(state.feed, [])
  }

  func test_serverTimeOnlyMovesForwardWithEventTimes() {
    let state = apply(fromSnapshot(snapshot(snapshotJson(virtualMs: 500))), event(1, "match_start", at: 100))
    XCTAssertEqual(state.serverTimeMs, 500)
    let later = apply(fromSnapshot(snapshot(snapshotJson(virtualMs: 500))), event(1, "match_start", at: 900))
    XCTAssertEqual(later.serverTimeMs, 900)
  }

  func test_eventsBeforeAnySnapshotOnlyAdvanceTheSeq() {
    let state = apply(.initial, goal(1, "home"), event(2, "match_end"))
    XCTAssertNil(state.match)
    XCTAssertEqual(state.appliedSeq, 2)
    XCTAssertEqual(state.serverTimeMs, 0)
  }

  func test_theFeedKeepsTheNewest50ItemsKeyedByEventId() {
    var state = fromSnapshot(snapshot(snapshotJson(adActive: false)))
    for seq in 1...60 {
      state = apply(state, event(seq, seq % 2 == 1 ? "ad_break_start" : "ad_break_end", at: seq))
    }
    XCTAssertEqual(state.feed.count, feedLimit)
    XCTAssertEqual(feedLimit, 50)
    XCTAssertEqual(state.feed[0].id, "evt-0060")
    XCTAssertEqual(Set(state.feed.map(\.id)).count, 50)
  }

  // MARK: formatting

  func test_formatMatchClockIsMMColonSSWithMinutesNotCappedAt99() {
    let cases = [(0, "00:00"), (61_999, "01:01"), (2_700_000, "45:00"), (5_999_000, "99:59"), (6_000_000, "100:00")]
    for (ms, text) in cases { XCTAssertEqual(formatMatchClock(ms), text, "\(ms)") }
  }

  func test_R08_periodLabelShowsUnknownValuesAsTheyAre() {
    let cases = [
      ("pre_match", "Pre-match"), ("first_half", "First half"), ("half_time", "Half time"),
      ("second_half", "Second half"), ("full_time", "Full time"), ("extra_time", "extra_time"),
    ]
    for (period, label) in cases { XCTAssertEqual(periodLabel(period), label) }
  }

  func test_matchClockMsIsZeroWithNoMatchAndFrozenWhenNoServerTimeIsKnown() {
    XCTAssertEqual(matchClockMs(.initial, 1000), 0)
    let state = apply(
      fromSnapshot(snapshot(snapshotJson(period: "pre_match", matchClockMs: 0))),
      event(1, "match_start", at: 0)
    )
    XCTAssertEqual(matchClockMs(state, nil), 0)
  }
}
