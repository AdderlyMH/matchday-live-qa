/// R-11 at large text sizes: what the match screen does at each Dynamic Type
/// size. The first iOS CI run's audit found team names, match-period,
/// ad-overlay and poll-question "may be clipped at larger Dynamic Type
/// sizes". Up to the largest non-accessibility size (xxxLarge) the screen is
/// exactly the phase 4B layout; at the five accessibility sizes it changes
/// as a whole (ADR 0011). The SwiftUI views read these decisions and only
/// draw them, so the decisions are tested on Linux.

/// SwiftUI's DynamicTypeSize, as the layout rules see it (Linux has no SwiftUI;
/// Sources/App maps one to the other).
enum TextSize: Int, CaseIterable, Comparable {
  case xSmall, small, medium, large, xLarge, xxLarge, xxxLarge
  case accessibility1, accessibility2, accessibility3, accessibility4, accessibility5

  static func < (a: TextSize, b: TextSize) -> Bool { a.rawValue < b.rawValue }

  var isAccessibilitySize: Bool { self >= .accessibility1 }

  /// Body text in points at this size (Apple's Human Interface Guidelines,
  /// Dynamic Type sizes); `.large`, 17 pt, is the default.
  var bodyPoints: Double {
    switch self {
    case .xSmall: 14
    case .small: 15
    case .medium: 16
    case .large: 17
    case .xLarge: 19
    case .xxLarge: 21
    case .xxxLarge: 23
    case .accessibility1: 28
    case .accessibility2: 33
    case .accessibility3: 40
    case .accessibility4: 47
    case .accessibility5: 53
    }
  }

  /// What @ScaledMetric(relativeTo: .body) scales by at this size.
  var scale: Double { bodyPoints / TextSize.large.bodyPoints }
}

/// The match screen's arrangement at one text size.
struct MatchScreenLayout: Equatable {
  /// Side by side, as at the default size, or one under the other.
  enum Arrangement: Equatable { case row, stacked }
  enum PlayerHeight: Equatable {
    /// Always 16:9 of its width.
    case fixed16by9
    /// At least 16:9, taller when its text (the ad overlay) needs more.
    case growsToFitText
  }
  enum Screen: Equatable {
    /// Everything on one screen; the poll and the feed share what is left (phase 3D).
    case fitsViewport
    /// The banner, score bar and player scroll away with the screen; below
    /// them the poll and the feed share one full viewport by the same rule.
    case scrollsWithPollAndFeedFillingViewport
  }

  /// The score bar's three columns (team names, scores, clock and period).
  let scoreBar: Arrangement
  /// The poll question and its countdown or "Results" label.
  let pollHeader: Arrangement
  /// The player (and the ad overlay in it).
  let player: PlayerHeight
  let screen: Screen
  /// Team names, the period and the poll question take as many lines as they need.
  let wrapsLongText: Bool

  /// Phase 4B's layout, unchanged.
  static let standard = MatchScreenLayout(
    scoreBar: .row, pollHeader: .row, player: .fixed16by9, screen: .fitsViewport, wrapsLongText: false)

  /// At accessibility sizes no text is squeezed: columns stack, text wraps,
  /// the player grows, and the screen scrolls instead of compressing.
  static let accessibility = MatchScreenLayout(
    scoreBar: .stacked,
    pollHeader: .stacked,
    player: .growsToFitText,
    screen: .scrollsWithPollAndFeedFillingViewport,
    wrapsLongText: true)

  static func forTextSize(_ size: TextSize) -> MatchScreenLayout {
    size.isAccessibilitySize ? .accessibility : .standard
  }

  /// The player's height at [width] when its text needs [textHeight].
  func playerHeight(width: Double, textHeight: Double) -> Double {
    let sixteenByNine = max(0, width) * 9 / 16
    switch player {
    case .fixed16by9: return sixteenByNine
    case .growsToFitText: return max(sixteenByNine, textHeight)
    }
  }
}

extension MatchScreenMetrics {
  /// At accessibility sizes (Screen.scrollsWithPollAndFeedFillingViewport):
  /// the height the poll and the feed share, one viewport inside the padding.
  func pollAndFeedHeightWhenScrolling(screenHeight: Double, safeTop: Double, safeBottom: Double) -> Double {
    max(0, screenHeight - safeTop - safeBottom - 2 * verticalPadding)
  }
}

extension MatchScreenLayout {
  /// The screen is one ScrollView at every size (so a text size change never
  /// rebuilds the view tree); it scrolls only at accessibility sizes.
  var scrolls: Bool { screen == .scrollsWithPollAndFeedFillingViewport }

  /// The height of the screen's blocks inside the ScrollView: exactly one
  /// viewport up to xxxLarge (the phase 3D layout), their natural height
  /// (nil) at accessibility sizes.
  func blocksHeight(viewport: Double) -> Double? { scrolls ? nil : max(0, viewport) }

  /// The height the poll and the feed share: what the other blocks leave
  /// (nil) up to xxxLarge, one full viewport at accessibility sizes.
  func pollAndFeedHeight(viewport: Double) -> Double? { scrolls ? max(0, viewport) : nil }
}
