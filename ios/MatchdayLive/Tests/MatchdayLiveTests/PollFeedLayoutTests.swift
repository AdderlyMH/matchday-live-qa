import XCTest

@testable import MatchdayLive

/// The small-screen rule of android phase 3D (R-11): the feed always keeps at
/// least one full row, and the poll takes its natural height up to what is
/// left, scrolling inside itself when that is not enough.
final class PollFeedLayoutTests: XCTestCase {
  func test_R11_onATallScreenThePollGetsItsNaturalHeightAndTheFeedTheRest() {
    let split = PollFeedSplit.compute(available: 500, pollIdeal: 240, feedMin: 96, gap: 8)
    XCTAssertEqual(split, PollFeedSplit(pollHeight: 240, feedTop: 248, feedHeight: 252))
  }

  func test_R11_onAShortScreenTheFeedKeepsItsRowAndThePollScrollsInTheRest() {
    let split = PollFeedSplit.compute(available: 300, pollIdeal: 400, feedMin: 96, gap: 8)
    XCTAssertEqual(split.feedHeight, 96)
    XCTAssertEqual(split.pollHeight, 196)
    XCTAssertTrue(split.pollScrolls(ideal: 400))
    XCTAssertFalse(PollFeedSplit.compute(available: 500, pollIdeal: 240, feedMin: 96, gap: 8).pollScrolls(ideal: 240))
  }

  func test_R11_withNoPollTheFeedTakesEverything() {
    XCTAssertEqual(
      PollFeedSplit.compute(available: 300, pollIdeal: nil, feedMin: 96, gap: 8),
      PollFeedSplit(pollHeight: 0, feedTop: 0, feedHeight: 300)
    )
  }

  func test_R11_lessRoomThanOneRowGivesItAllToTheFeedAndNeverANegativeHeight() {
    let split = PollFeedSplit.compute(available: 60, pollIdeal: 200, feedMin: 96, gap: 8)
    XCTAssertEqual(split.pollHeight, 0)
    XCTAssertGreaterThanOrEqual(split.feedHeight, 0)
    XCTAssertLessThanOrEqual(split.feedTop + split.feedHeight, 60)
  }

  /// The smallest iPhone iOS 17 supports, iPhone SE (2nd/3rd gen): 375 x 667 pt,
  /// 20 pt status bar, no home indicator inset. The chrome above the poll and the
  /// feed is the screen's own layout (MatchScreenMetrics), so this is the
  /// screen as drawn, not a guess.
  func test_R11_onTheSmallestSupportedIPhoneAPollAndOneFeedRowBothFit() {
    let metrics = MatchScreenMetrics.standard
    let available = metrics.pollAndFeedHeight(
      screenHeight: 667,
      safeTop: 20,
      safeBottom: 0,
      width: 375,
      textScale: 1,
      bannerShown: true
    )
    XCTAssertGreaterThan(available, metrics.feedMinHeight(textScale: 1) + metrics.pollFeedGap + 100)
    let split = PollFeedSplit.compute(
      available: available,
      pollIdeal: 400,
      feedMin: metrics.feedMinHeight(textScale: 1),
      gap: metrics.pollFeedGap
    )
    XCTAssertEqual(split.feedHeight, metrics.feedMinHeight(textScale: 1), accuracy: 0.001)
    XCTAssertGreaterThan(split.pollHeight, 100, "the poll keeps room to scroll its options")
  }

  func test_R11_atTheLargestTextSizeTheFeedStillKeepsItsRow() {
    let metrics = MatchScreenMetrics.standard
    let scale = 2.0  // well beyond the largest non-accessibility Dynamic Type size
    let available = metrics.pollAndFeedHeight(
      screenHeight: 667,
      safeTop: 20,
      safeBottom: 0,
      width: 375,
      textScale: scale,
      bannerShown: true
    )
    let split = PollFeedSplit.compute(
      available: available,
      pollIdeal: 600,
      feedMin: metrics.feedMinHeight(textScale: scale),
      gap: metrics.pollFeedGap
    )
    XCTAssertEqual(split.feedHeight, min(available, metrics.feedMinHeight(textScale: scale)), accuracy: 0.001)
    XCTAssertGreaterThanOrEqual(split.pollHeight, 0)
  }
}
