import XCTest

@testable import MatchdayLive

/// R-11 at large text sizes (the first iOS CI run's audit: team names,
/// match-period, ad-overlay and poll-question "may be clipped at larger
/// Dynamic Type sizes"). The layout changes only at accessibility sizes; at
/// every other size the screen is exactly the phase 4B layout.
final class AccessibleLayoutTests: XCTestCase {
  // MARK: text sizes

  func test_onlyTheFiveAccessibilitySizesAreAccessibilitySizes() {
    XCTAssertEqual(
      TextSize.allCases.filter(\.isAccessibilitySize),
      [.accessibility1, .accessibility2, .accessibility3, .accessibility4, .accessibility5])
    XCTAssertFalse(TextSize.xxxLarge.isAccessibilitySize, "the largest size before the accessibility sizes")
  }

  /// Apple's body text sizes (Human Interface Guidelines, Dynamic Type sizes):
  /// what @ScaledMetric(relativeTo: .body) scales by.
  func test_theBodyTextScaleIsAppleBodySizeOverTheDefault17pt() {
    XCTAssertEqual(TextSize.allCases.map(\.bodyPoints), [14, 15, 16, 17, 19, 21, 23, 28, 33, 40, 47, 53])
    XCTAssertEqual(TextSize.large.scale, 1)
    XCTAssertEqual(TextSize.accessibility5.scale, 53.0 / 17.0, accuracy: 1e-9)
  }

  // MARK: which layout at which size

  func test_atTheDefaultSizeTheLayoutIsThePhase4BLayout() {
    XCTAssertEqual(MatchScreenLayout.forTextSize(.large), .standard)
    XCTAssertEqual(
      MatchScreenLayout.standard,
      MatchScreenLayout(
        scoreBar: .row, pollHeader: .row, player: .fixed16by9, screen: .fitsViewport, wrapsLongText: false))
  }

  func test_upToTheLargestNonAccessibilitySizeNothingChanges() {
    for size in TextSize.allCases where !size.isAccessibilitySize {
      XCTAssertEqual(MatchScreenLayout.forTextSize(size), .standard, "\(size)")
    }
  }

  func test_atEveryAccessibilitySizeTheScreenStacksWrapsGrowsAndScrolls() {
    let expected = MatchScreenLayout(
      scoreBar: .stacked,
      pollHeader: .stacked,
      player: .growsToFitText,
      screen: .scrollsWithPollAndFeedFillingViewport,
      wrapsLongText: true)
    XCTAssertEqual(MatchScreenLayout.accessibility, expected)
    for size in TextSize.allCases where size.isAccessibilitySize {
      XCTAssertEqual(MatchScreenLayout.forTextSize(size), expected, "\(size)")
    }
  }

  // MARK: the player

  // MARK: one view structure at every size (the third iOS CI run)

  /// The screen is one ScrollView at every size, so changing the text size
  /// never rebuilds the view tree (the audit changes it, and lost every
  /// element when the tree was swapped). Up to xxxLarge the blocks are exactly
  /// one viewport high and the poll and the feed share what the other blocks
  /// leave (phase 3D, unchanged); at accessibility sizes the blocks take their
  /// natural height and the poll and the feed share one viewport.
  func test_atStandardSizesTheBlocksAreOneViewportHighAndThePollAndFeedTakeWhatIsLeft() {
    XCTAssertEqual(MatchScreenLayout.standard.blocksHeight(viewport: 780), 780)
    XCTAssertNil(MatchScreenLayout.standard.pollAndFeedHeight(viewport: 780))
    XCTAssertFalse(MatchScreenLayout.standard.scrolls)
  }

  func test_atAccessibilitySizesTheBlocksGrowAndThePollAndFeedAreOneViewportHigh() {
    XCTAssertNil(MatchScreenLayout.accessibility.blocksHeight(viewport: 780))
    XCTAssertEqual(MatchScreenLayout.accessibility.pollAndFeedHeight(viewport: 780), 780)
    XCTAssertTrue(MatchScreenLayout.accessibility.scrolls)
    XCTAssertEqual(MatchScreenLayout.accessibility.pollAndFeedHeight(viewport: -1), 0, "never negative")
    XCTAssertEqual(MatchScreenLayout.standard.blocksHeight(viewport: -1), 0, "never negative")
  }

  func test_theStandardPlayerStays16by9WhateverItsTextNeeds() {
    XCTAssertEqual(MatchScreenLayout.standard.playerHeight(width: 370, textHeight: 50), 370 * 9 / 16)
    XCTAssertEqual(MatchScreenLayout.standard.playerHeight(width: 370, textHeight: 900), 370 * 9 / 16)
  }

  func test_atAccessibilitySizesThePlayerIsAtLeast16by9AndGrowsToFitItsText() {
    let layout = MatchScreenLayout.accessibility
    XCTAssertEqual(layout.playerHeight(width: 370, textHeight: 50), 370 * 9 / 16, "short text: still 16:9")
    XCTAssertEqual(layout.playerHeight(width: 370, textHeight: 520), 520, "long text: the box grows, nothing clips")
    XCTAssertEqual(layout.playerHeight(width: -5, textHeight: -1), 0, "never negative")
  }

  // MARK: the small-screen rule (phase 3D) at accessibility sizes

  /// At accessibility sizes the score bar, the banner and the player scroll
  /// away with the screen, and the poll and the feed share one viewport by
  /// the same rule as at every other size: the feed keeps a full row (scaled
  /// with the text), the poll scrolls in the rest. Checked on the smallest
  /// supported iPhone (375 x 667 pt, 20 pt status bar) at the largest size.
  func test_R11_atTheLargestAccessibilitySizeOnTheSmallestIPhoneTheFeedKeepsARowAndThePollScrolls() {
    let metrics = MatchScreenMetrics.standard
    let scale = TextSize.accessibility5.scale
    let available = metrics.pollAndFeedHeightWhenScrolling(screenHeight: 667, safeTop: 20, safeBottom: 0)
    XCTAssertEqual(available, 667 - 20 - 2 * 8)
    let split = PollFeedSplit.compute(
      available: available, pollIdeal: 900, feedMin: metrics.feedMinHeight(textScale: scale), gap: metrics.pollFeedGap)
    XCTAssertEqual(split.feedHeight, metrics.feedMinHeight(textScale: scale), accuracy: 0.001)
    XCTAssertGreaterThan(split.pollHeight, 100, "the poll keeps room to scroll its options")
    XCTAssertTrue(split.pollScrolls(ideal: 900))
  }

  /// The largest size that keeps the standard layout, on the same iPhone: the
  /// screen still fits (nothing scrolls away) and the feed keeps its row.
  func test_R11_atTheLargestNonAccessibilitySizeOnTheSmallestIPhoneTheFeedKeepsARow() {
    let metrics = MatchScreenMetrics.standard
    let scale = TextSize.xxxLarge.scale
    let available = metrics.pollAndFeedHeight(
      screenHeight: 667, safeTop: 20, safeBottom: 0, width: 375, textScale: scale, bannerShown: true)
    let split = PollFeedSplit.compute(
      available: available, pollIdeal: 400, feedMin: metrics.feedMinHeight(textScale: scale), gap: metrics.pollFeedGap)
    XCTAssertEqual(split.feedHeight, metrics.feedMinHeight(textScale: scale), accuracy: 0.001)
    XCTAssertGreaterThan(split.pollHeight, 0)
  }
}
