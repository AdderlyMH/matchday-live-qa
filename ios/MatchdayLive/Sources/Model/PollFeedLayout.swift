/// How the poll panel and the feed share the height left under the player
/// (android phase 3D, ADR 0007 point 12; R-11): the feed always keeps at least
/// one full row, and the poll takes its natural height up to what is left,
/// scrolling inside itself when that is not enough. On a tall screen nothing
/// changes. The SwiftUI `PollFeedLayout` places its two children with this.
struct PollFeedSplit: Equatable {
  let pollHeight: Double
  let feedTop: Double
  let feedHeight: Double

  /// [pollIdeal] is the poll panel's natural height, nil when no poll shows.
  static func compute(available: Double, pollIdeal: Double?, feedMin: Double, gap: Double) -> PollFeedSplit {
    let height = max(0, available)
    guard let pollIdeal else { return PollFeedSplit(pollHeight: 0, feedTop: 0, feedHeight: height) }
    let feedKeeps = min(feedMin, height)
    let poll = min(max(0, pollIdeal), max(0, height - feedKeeps - gap))
    let feedTop = min(height, poll + gap)
    return PollFeedSplit(pollHeight: poll, feedTop: feedTop, feedHeight: max(0, height - feedTop))
  }

  /// True when the poll got less than its natural height and scrolls.
  func pollScrolls(ideal: Double) -> Bool { pollHeight < ideal }
}

/// The match screen's fixed measures, shared by the SwiftUI layout and the
/// small-screen tests, so the tests check the screen as drawn.
struct MatchScreenMetrics {
  /// Outer padding: 16 pt at the sides, 8 pt above and below.
  let horizontalPadding: Double
  let verticalPadding: Double
  /// Space between the screen's blocks.
  let spacing: Double
  let pollFeedGap: Double
  /// One full feed row at the default text size; scaled with Dynamic Type.
  let feedRow: Double
  /// Every control is at least this tall (Apple's minimum is 44 pt).
  let touchTarget: Double

  static let standard = MatchScreenMetrics(
    horizontalPadding: 16,
    verticalPadding: 8,
    spacing: 8,
    pollFeedGap: 8,
    feedRow: 96,
    touchTarget: 56
  )

  func feedMinHeight(textScale: Double) -> Double { feedRow * textScale }

  /// The 16:9 player at this screen width.
  func playerHeight(width: Double) -> Double { (width - 2 * horizontalPadding) * 9 / 16 }

  /// An estimate of the score bar (two lines of body text plus padding) and of the banner, for tests.
  func scoreBarEstimate(textScale: Double) -> Double { 2 * 22 * textScale + 24 }

  func bannerEstimate(textScale: Double) -> Double { 22 * textScale + 24 }

  /// The height left for the poll and the feed on a screen of this size.
  func pollAndFeedHeight(
    screenHeight: Double,
    safeTop: Double,
    safeBottom: Double,
    width: Double,
    textScale: Double,
    bannerShown: Bool
  ) -> Double {
    var left = screenHeight - safeTop - safeBottom - 2 * verticalPadding
    if bannerShown { left -= bannerEstimate(textScale: textScale) + spacing }
    left -= scoreBarEstimate(textScale: textScale) + spacing
    left -= playerHeight(width: width) + spacing
    left -= 1 + spacing  // the 1 pt announcer
    return max(0, left)
  }
}
