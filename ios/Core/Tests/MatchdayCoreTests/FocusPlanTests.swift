import XCTest

@testable import MatchdayCore

private let options = ["poll-option--option-a", "poll-option--option-b", "poll-option--option-c"]

private let feedOnly = FocusPlan.Layout(groups: [FocusPlan.Group(id: "feed", items: ["feed-list"])])
private let pollOpenLayout = FocusPlan.Layout(groups: [
  FocusPlan.Group(id: "poll", items: options, claimsFocus: true),
  FocusPlan.Group(id: "feed", items: ["feed-list"]),
])
private let pollResults = FocusPlan.Layout(groups: [
  FocusPlan.Group(id: "poll", items: ["poll-dismiss"], claimsFocus: true),
  FocusPlan.Group(id: "feed", items: ["feed-list"]),
])
private let noPollLayout = FocusPlan.Layout(groups: [
  FocusPlan.Group(id: "poll", items: [], claimsFocus: true),
  FocusPlan.Group(id: "feed", items: ["feed-list"]),
])

private func pollView(_ phase: PollPanelPhase) -> PollView {
  PollView(
    id: "poll-1",
    question: "Q",
    phase: phase,
    options: ["option-a", "option-b", "option-c"].map {
      PollOptionView(id: $0, label: $0, count: 0, percent: 0, chosen: false)
    },
    total: 0,
    countdown: "0:30",
    voteStatus: "",
    selectable: phase == .open
  )
}

/// Port of android/core FocusPlanTest (R-11).
final class FocusPlanTests: XCTestCase {
  func test_R01_R11_whenThePollPanelAppearsFocusMovesToTheFirstOption() {
    XCTAssertEqual(FocusPlan.next(prev: feedOnly, next: pollOpenLayout, focus: "feed-list"), options[0])
    XCTAssertEqual(FocusPlan.next(prev: noPollLayout, next: pollOpenLayout, focus: "feed-list"), options[0])
  }

  func test_R11_anUnchangedLayoutKeepsFocusWhereItIs() {
    XCTAssertEqual(FocusPlan.next(prev: pollOpenLayout, next: pollOpenLayout, focus: options[2]), options[2])
    XCTAssertEqual(FocusPlan.next(prev: pollOpenLayout, next: pollOpenLayout, focus: "feed-list"), "feed-list")
  }

  func test_R11_afterThePollClosesFocusMovesToPollDismiss() {
    XCTAssertEqual(FocusPlan.next(prev: pollOpenLayout, next: pollResults, focus: options[1]), "poll-dismiss")
    XCTAssertEqual(FocusPlan.next(prev: pollOpenLayout, next: pollResults, focus: "feed-list"), "poll-dismiss")
  }

  func test_R11_afterDismissFocusMovesToFeedList() {
    XCTAssertEqual(FocusPlan.next(prev: pollResults, next: noPollLayout, focus: "poll-dismiss"), "feed-list")
  }

  func test_R06_R11_whenThePanelDisappearsFocusFallsBackToFeedList() {
    XCTAssertEqual(FocusPlan.next(prev: pollOpenLayout, next: feedOnly, focus: options[1]), "feed-list")
    XCTAssertEqual(FocusPlan.next(prev: pollOpenLayout, next: noPollLayout, focus: options[1]), "feed-list")
    XCTAssertEqual(FocusPlan.next(prev: pollResults, next: feedOnly, focus: "poll-dismiss"), "feed-list")
  }

  func test_R11_whenTheFocusedItemDisappearsButItsGroupStaysFocusGoesToTheNearestItem() {
    let fewer = FocusPlan.Layout(groups: [
      FocusPlan.Group(id: "poll", items: Array(options.prefix(2)), claimsFocus: true),
      FocusPlan.Group(id: "feed", items: ["feed-list"]),
    ])
    XCTAssertEqual(FocusPlan.next(prev: pollOpenLayout, next: fewer, focus: options[2]), options[1])
  }

  func test_R11_focusIsNeverLost_withNoFeedListItTakesTheFirstFocusableElseTheFallbackId() {
    let other = FocusPlan.Layout(groups: [FocusPlan.Group(id: "menu", items: ["menu-a"])])
    XCTAssertEqual(FocusPlan.next(prev: feedOnly, next: other, focus: "feed-list"), "menu-a")
    XCTAssertEqual(FocusPlan.next(prev: feedOnly, next: .empty, focus: "feed-list"), FocusPlan.fallback)
    XCTAssertEqual(FocusPlan.next(prev: .empty, next: .empty, focus: "gone"), FocusPlan.fallback)
    XCTAssertEqual(FocusPlan.fallback, "feed-list")
  }

  func test_aClaimingGroupThatKeepsTheSameItemsDoesNotStealFocusBack() {
    XCTAssertEqual(FocusPlan.next(prev: pollOpenLayout, next: pollOpenLayout, focus: "feed-list"), "feed-list")
  }

  func test_R01_aPanelThatComesBackAfterAnAdBreakClaimsFocusAgain() {
    let hidden = FocusPlan.next(prev: pollOpenLayout, next: noPollLayout, focus: options[1])
    XCTAssertEqual(FocusPlan.next(prev: noPollLayout, next: pollOpenLayout, focus: hidden), options[0])
  }

  func test_R11_theLayoutOfAScreen_optionsWhileOpenPollDismissForResultsFeedListAlways() {
    XCTAssertEqual(FocusPlan.layoutOf(UiState(poll: pollView(.open))), pollOpenLayout)
    XCTAssertEqual(FocusPlan.layoutOf(UiState(poll: pollView(.results))), pollResults)
    XCTAssertEqual(FocusPlan.layoutOf(UiState()), noPollLayout)
  }
}
