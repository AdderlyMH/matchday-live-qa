import Foundation

/// The shared element ids of test-plan/element-ids.md, used as SwiftUI
/// `accessibilityIdentifier`s (phase 4B). ElementIdsTests parses that table and
/// fails if this enum and the table drift apart. Ids with a key use the
/// table's template text, for example `poll-option--<option id>`; the
/// functions below fill the key in.
public enum ElementIds {
  public static let appRoot = "app-root"
  public static let connectionBanner = "connection-banner"
  public static let scoreBar = "score-bar"
  public static let scoreHome = "score-home"
  public static let scoreAway = "score-away"
  public static let matchClock = "match-clock"
  public static let matchPeriod = "match-period"
  public static let playerSurface = "player-surface"
  public static let playerState = "player-state"
  public static let adOverlay = "ad-overlay"
  public static let feedList = "feed-list"
  public static let feedItem = "feed-item--<event id>"
  public static let pollPanel = "poll-panel"
  public static let pollQuestion = "poll-question"
  public static let pollOption = "poll-option--<option id>"
  public static let pollCount = "poll-count--<option id>"
  public static let pollCountdown = "poll-countdown"
  public static let pollVoteStatus = "poll-vote-status"
  public static let pollResultsLabel = "poll-results-label"
  public static let pollDismiss = "poll-dismiss"
  public static let announcer = "announcer"

  /// Every id and template this app uses, exactly as the table writes it.
  public static let all: Set<String> = [
    appRoot, connectionBanner, scoreBar, scoreHome, scoreAway, matchClock, matchPeriod, playerSurface,
    playerState, adOverlay, feedList, feedItem, pollPanel, pollQuestion, pollOption, pollCount, pollCountdown,
    pollVoteStatus, pollResultsLabel, pollDismiss, announcer,
  ]

  public static func feedItem(_ eventId: String) -> String {
    feedItem.replacingOccurrences(of: "<event id>", with: eventId)
  }

  public static func pollOption(_ optionId: String) -> String {
    pollOption.replacingOccurrences(of: "<option id>", with: optionId)
  }

  public static func pollCount(_ optionId: String) -> String {
    pollCount.replacingOccurrences(of: "<option id>", with: optionId)
  }
}
