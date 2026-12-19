import MatchdayCore
import XCTest

@testable import MatchdayLive

// R-07 (docs/adr/0015, phase 7B; port of android/app OverlayV2ModelTest):
// overlay v2's screen model. Its texts come from its own table and its poll
// card from its own builder, and for every screen the model equals v1's
// except the overlay version itself.

private let teams = MatchView(
  homeName: "Lumen Bay Lanterns", awayName: "Ironvale Foxes", homeShort: "LBL", awayShort: "IVF",
  homeScore: 2, awayScore: 1, clock: "61:04", period: "Second half")

private func pollOf(_ phase: PollPanelPhase, chosen: String?, status: String) -> PollView {
  PollView(
    id: "poll-1",
    question: "Who will score next?",
    phase: phase,
    options: [
      PollOptionView(id: "option-a", label: "Lumen Bay Lanterns", count: 3, percent: 60, chosen: chosen == "option-a"),
      PollOptionView(id: "option-b", label: "Ironvale Foxes", count: 2, percent: 40, chosen: chosen == "option-b"),
      PollOptionView(id: "option-c", label: "No more goals", count: 0, percent: 0, chosen: chosen == "option-c"),
    ],
    total: 5,
    countdown: phase == .open ? "0:17" : "Closed",
    voteStatus: status,
    selectable: phase == .open
  )
}

/// Screens as v1's core gives them: never the ad and a poll together (R-01).
private func screens() -> [UiState] {
  var polls: [PollView?] = [nil]
  for phase in [PollPanelPhase.open, .results] {
    for chosen in [nil, "option-a", "option-c"] {
      for status in ["", "Vote sent", "Voted", "Already voted: Ironvale Foxes"] {
        polls.append(pollOf(phase, chosen: chosen, status: status))
      }
    }
  }
  let feeds: [[FeedItem]] = [
    [], [FeedItem(id: "evt-0001", seq: 1, at: 0, kind: .goal, text: "Goal! Lumen Bay Lanterns 1-0")],
  ]
  var out: [UiState] = []
  for down in [false, true] {
    for match in [nil, teams] {
      for feed in feeds {
        for focus in ["feed-list", "poll-option--option-b", "poll-dismiss"] {
          for announcement in ["", "Poll open: Who will score next?"] {
            out.append(
              UiState(
                connectionDown: down, match: match, playerState: playerAd, adVisible: true, poll: nil,
                feed: feed, focus: focus, announcement: announcement))
            for poll in polls {
              out.append(
                UiState(
                  connectionDown: down, match: match, playerState: playerPlaying, adVisible: false, poll: poll,
                  feed: feed, focus: focus, announcement: announcement))
            }
          }
        }
      }
    }
  }
  return out
}

final class OverlayV2ModelTests: XCTestCase {
  func test_R07_v1AndV2GiveTheSameScreenModelForEveryScreen() {
    let all = screens()
    XCTAssertGreaterThan(all.count, 1000)
    for ui in all {
      var asV1 = ui
      asV1.overlayVersion = 1
      var asV2 = ui
      asV2.overlayVersion = 2
      let v1 = ScreenModel(asV1)
      var v2 = ScreenModel(asV2)
      XCTAssertEqual(v1.overlayVersion, 1)
      XCTAssertEqual(v2.overlayVersion, 2)
      v2.overlayVersion = 1
      XCTAssertEqual(v1, v2, "v1 and v2 differ for \(ui)")
      XCTAssertEqual(v1.elementIds, v2.elementIds)
      XCTAssertEqual(v1.focusRequestKey, v2.focusRequestKey)
    }
  }

  func test_R07_v2sTextsAreTheSharedOnes() {
    XCTAssertEqual(OverlayCopy.adCover, ScreenModel.adBreak)
    XCTAssertEqual(OverlayCopy.reconnecting, ScreenModel.reconnecting)
    XCTAssertEqual(OverlayCopy.results, ScreenModel.results)
    XCTAssertEqual(OverlayCopy.closeResults, ScreenModel.dismiss)
    XCTAssertEqual(OverlayCopy.yourVote, ScreenModel.yourVote)
    let ad = ScreenModel(
      UiState(connectionDown: false, playerState: playerAd, adVisible: true, overlayVersion: 2))
    XCTAssertEqual(ad.adOverlay, "Ad break. The match is back soon.")
    XCTAssertEqual(ad.playerState, "ad")
  }

  /// v2 keeps the screen's own rule too: never a poll card while the ad cover is up, even if a state said so.
  func test_R01_v2NeverShowsThePollCardUnderTheAdCover() {
    let both = UiState(
      connectionDown: false, playerState: playerAd, adVisible: true,
      poll: pollOf(.open, chosen: nil, status: ""), overlayVersion: 2)
    let model = ScreenModel(both)
    XCTAssertNotNil(model.adOverlay)
    XCTAssertNil(model.poll)
  }
}
