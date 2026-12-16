import MatchdayCore
import XCTest

@testable import MatchdayLive

private let match = MatchView(
  homeName: "Lumen Bay Lanterns",
  awayName: "Ironvale Foxes",
  homeShort: "LBL",
  awayShort: "IVF",
  homeScore: 1,
  awayScore: 0,
  clock: "45:00",
  period: "Half time"
)

private func poll(_ phase: PollPanelPhase, chosen: String? = nil) -> PollView {
  PollView(
    id: "poll-1",
    question: "Who will score next?",
    phase: phase,
    options: [
      PollOptionView(id: "option-a", label: "Lumen Bay Lanterns", count: 1, percent: 25, chosen: chosen == "option-a"),
      PollOptionView(id: "option-b", label: "Ironvale Foxes", count: 3, percent: 75, chosen: chosen == "option-b"),
    ],
    total: 4,
    countdown: phase == .open ? "0:28" : "Closed",
    voteStatus: chosen == nil ? "" : "Voted",
    selectable: phase == .open
  )
}

/// Port of android/app ScreenModelTest: every text and id the screen shows.
final class ScreenModelTests: XCTestCase {
  func test_R02_beforeTheFirstSnapshotTheBannerShowsAndTheScoreBarHasPlaceholders() {
    let model = ScreenModel(UiState())
    XCTAssertEqual(model.banner, "Reconnecting...")
    XCTAssertEqual(model.homeScore, "0")
    XCTAssertEqual(model.clock, "00:00")
    XCTAssertNil(model.poll)
    XCTAssertEqual(model.focus, "feed-list")
    XCTAssertEqual(model.feedEmptyText, "Match events appear here.")
  }

  func test_scoreBarTexts_scoresAreDigitsOnlyClockAndPeriodAsTheStateSays() {
    let model = ScreenModel(UiState(connectionDown: false, match: match))
    XCTAssertNil(model.banner)
    XCTAssertEqual(
      [model.homeName, model.awayName, model.homeScore, model.awayScore, model.clock, model.period],
      ["Lumen Bay Lanterns", "Ironvale Foxes", "1", "0", "45:00", "Half time"]
    )
    XCTAssertTrue(model.homeScore.allSatisfy(\.isNumber))
  }

  func test_R01_theAdOverlayTextExistsOnlyDuringAnAdBreakWithPlayerStateAd() {
    let ad = ScreenModel(UiState(playerState: playerAd, adVisible: true))
    XCTAssertEqual(ad.playerState, "ad")
    XCTAssertEqual(ad.adOverlay, "Ad break. The match is back soon.")
    XCTAssertNil(ScreenModel(UiState()).adOverlay)
  }

  func test_R01_theAdOverlayAndThePollPanelAreNeverBothInTheModel() {
    // UiState already guarantees it (isPollPanelVisible); the screen model must not undo it.
    let both = ScreenModel(UiState(playerState: playerAd, adVisible: true, poll: poll(.open)))
    XCTAssertNotNil(both.adOverlay)
    XCTAssertNil(both.poll, "the ad overlay wins: no poll panel while it shows")
  }

  func test_R11_anOpenPoll_optionButtonsNamedByTheirVisibleLabelDigitCountsCountdownNoResults() throws {
    let panel = try XCTUnwrap(ScreenModel(UiState(poll: poll(.open))).poll)
    XCTAssertEqual(panel.question, "Who will score next?")
    XCTAssertEqual(panel.countdown, "0:28")
    XCTAssertNil(panel.resultsLabel)
    XCTAssertNil(panel.dismissText)
    XCTAssertEqual(panel.rows.map(\.id), ["poll-option--option-a", "poll-option--option-b"])
    XCTAssertEqual(panel.rows.map(\.countId), ["poll-count--option-a", "poll-count--option-b"])
    XCTAssertEqual(panel.rows.map(\.countText), ["1", "3"])
    XCTAssertEqual(panel.rows.map(\.percentText), ["25%", "75%"])
    XCTAssertTrue(panel.rows.allSatisfy(\.selectable))
    // The accessible name is the visible text, so it always contains the label (WCAG 2.5.3).
    for row in panel.rows { XCTAssertTrue(row.buttonText.contains(row.label)) }
  }

  func test_R03_theChosenOptionSaysSoInItsVisibleTextWhichIsAlsoItsName() throws {
    let rows = try XCTUnwrap(ScreenModel(UiState(poll: poll(.open, chosen: "option-b"))).poll).rows
    XCTAssertEqual(rows[1].buttonText, "Ironvale Foxes. Your vote")
    XCTAssertEqual(rows[0].buttonText, "Lumen Bay Lanterns")
    XCTAssertTrue(rows[1].chosen)
  }

  func test_R11_results_resultsLabelDismissButtonNoCountdownRowsNotSelectable() throws {
    let panel = try XCTUnwrap(ScreenModel(UiState(poll: poll(.results, chosen: "option-a"))).poll)
    XCTAssertEqual(panel.resultsLabel, "Results")
    XCTAssertEqual(panel.dismissText, "Close results")
    XCTAssertNil(panel.countdown)
    XCTAssertEqual(panel.voteStatus, "Voted")
    XCTAssertTrue(panel.rows.allSatisfy { !$0.selectable })
  }

  func test_feedRowsAreKeyedByEventIdNewestFirstAndTheAnnouncementAndFocusPassThrough() {
    let feed = [
      FeedItem(id: "evt-0002", seq: 2, at: 0, kind: .pollOpen, text: "Poll open: Who will score next?"),
      FeedItem(id: "evt-0001", seq: 1, at: 0, kind: .adBreakEnd, text: "Back to the match"),
    ]
    let model = ScreenModel(UiState(feed: feed, focus: "poll-option--option-a", announcement: "Poll open: Q"))
    XCTAssertEqual(
      model.feed,
      [
        FeedRow(id: "feed-item--evt-0002", text: "Poll open: Who will score next?"),
        FeedRow(id: "feed-item--evt-0001", text: "Back to the match"),
      ]
    )
    XCTAssertEqual(model.announcement, "Poll open: Q")
    XCTAssertEqual(model.focus, "poll-option--option-a")
  }

  func test_R11_everyIdTheModelHandsOutIsASharedElementId() throws {
    let model = ScreenModel(
      UiState(
        match: match,
        poll: poll(.results),
        feed: [FeedItem(id: "evt-0001", seq: 1, at: 0, kind: .kickOff, text: "Kick-off")]
      )
    )
    let panel = try XCTUnwrap(model.poll)
    let ids = panel.rows.flatMap { [$0.id, $0.countId] } + model.feed.map(\.id)
    let templates = ids.map { id in
      id.replacingOccurrences(of: #"--.*$"#, with: "--<key>", options: .regularExpression)
    }
    let known = ElementIds.all.map {
      $0.replacingOccurrences(of: #"--.*$"#, with: "--<key>", options: .regularExpression)
    }
    for template in templates { XCTAssertTrue(known.contains(template), template) }
  }
}
