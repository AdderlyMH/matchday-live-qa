import MatchdayCore

// Every text and element id the screen shows, mapped from a UiState by pure
// functions, so the SwiftUI code only lays them out (a port of android/app
// ScreenModel). Accessibility rule: a control's accessible name comes from its
// visible text, never from a different label, so the name always contains the
// visible text (WCAG 2.5.3, the bug tv-web had).

struct FeedRow: Equatable, Identifiable {
  /// feed-item--<event id>
  let id: String
  let text: String
}

struct OptionRow: Equatable, Identifiable {
  let optionId: String
  /// poll-option--<id>: the button while open, the result row after close.
  let id: String
  /// poll-count--<id>: digits only.
  let countId: String
  let label: String
  /// The button's visible text, which is also its accessible name.
  let buttonText: String
  let countText: String
  let percentText: String
  let selectable: Bool
  let chosen: Bool
}

struct PollPanelModel: Equatable {
  let question: String
  /// M:SS while open; nil once closed (poll-countdown is absent then).
  let countdown: String?
  let voteStatus: String
  /// "Results" once closed; nil while open.
  let resultsLabel: String?
  let rows: [OptionRow]
  /// The dismiss button's text once closed; nil while open.
  let dismissText: String?
}

struct ScreenModel: Equatable {
  static let reconnecting = "Reconnecting..."
  static let results = "Results"
  static let dismiss = "Close results"
  static let yourVote = "Your vote"
  static let adBreak = "Ad break. The match is back soon."
  static let feedEmpty = "Match events appear here."
  static let feedTitle = "Match feed"

  /// "Reconnecting..." while either connection is down; nil otherwise (the banner is absent).
  let banner: String?
  let homeName: String
  let awayName: String
  let homeScore: String
  let awayScore: String
  let clock: String
  let period: String
  let playerState: String
  /// The ad overlay text while an ad break is active; nil otherwise.
  let adOverlay: String?
  /// Never together with `adOverlay` (R-01).
  let poll: PollPanelModel?
  let feed: [FeedRow]
  let feedEmptyText: String
  let announcement: String
  /// Shared id of the element that should have focus.
  let focus: String
  /// 1 (the classic overlay) or 2 (overlay.v2): which overlay draws the banner, the ad cover and the poll.
  var overlayVersion: Int

  /// The periods match-period can show once a match is known (element-ids.md).
  static let periods: Set<String> = ["Pre-match", "First half", "Half time", "Second half", "Full time"]

  /// Connected, with a real match period: what the UI tests wait for after
  /// launch, and from when the frame recorder checks focus (I2).
  var isReady: Bool { banner == nil && Self.periods.contains(period) }

  /// Every shared id this screen shows: MatchScreen draws exactly these. The
  /// frame recorder's "on screen", and how the view model knows an update
  /// removed the element focus was on.
  var elementIds: [String] {
    var ids = [
      ElementIds.appRoot, ElementIds.scoreBar, ElementIds.scoreHome, ElementIds.scoreAway,
      ElementIds.matchClock, ElementIds.matchPeriod, ElementIds.playerSurface, ElementIds.playerState,
      ElementIds.feedList, ElementIds.announcer,
    ]
    if banner != nil { ids.append(ElementIds.connectionBanner) }
    if adOverlay != nil { ids.append(ElementIds.adOverlay) }
    if let poll {
      ids += [ElementIds.pollPanel, ElementIds.pollQuestion, ElementIds.pollVoteStatus]
      if poll.countdown != nil { ids.append(ElementIds.pollCountdown) }
      if poll.resultsLabel != nil { ids.append(ElementIds.pollResultsLabel) }
      for row in poll.rows { ids += [row.id, row.countId] }
      if poll.dismissText != nil { ids.append(ElementIds.pollDismiss) }
    }
    return ids + feed.map(\.id)
  }

  /// Changes exactly when VoiceOver focus should be moved: the focus target
  /// changed, or the poll panel appeared, disappeared or turned into results
  /// (android MatchContent's focus key). A ticking countdown does not change it.
  var focusRequestKey: String {
    let panel = poll == nil ? "none" : (poll?.resultsLabel == nil ? "open" : "results")
    return "\(focus)|\(panel)"
  }

  init(_ ui: UiState) {
    let match = ui.match
    overlayVersion = ui.overlayVersion
    homeName = match?.homeName ?? "Home"
    awayName = match?.awayName ?? "Away"
    homeScore = String(match?.homeScore ?? 0)
    awayScore = String(match?.awayScore ?? 0)
    clock = match?.clock ?? "00:00"
    period = match?.period ?? ""
    playerState = ui.playerState
    if ui.overlayVersion == 2 {
      // Overlay v2 (phase 7B, OverlayModelV2.swift): its own table and builder.
      let overlay = OverlayModel(v2: ui)
      banner = overlay.banner
      adOverlay = overlay.adOverlay
      poll = overlay.poll
    } else {
      banner = ui.connectionDown ? Self.reconnecting : nil
      adOverlay = ui.adVisible ? Self.adBreak : nil
      // The core never shows a poll during an ad break (isPollPanelVisible);
      // the screen keeps the rule even if a state ever said otherwise.
      poll = ui.adVisible ? nil : ui.poll.map(Self.panel)
    }
    feed = ui.feed.map { FeedRow(id: ElementIds.feedItem($0.id), text: $0.text) }
    feedEmptyText = Self.feedEmpty
    announcement = ui.announcement
    focus = ui.focus
  }

  private static func panel(_ poll: PollView) -> PollPanelModel {
    let open = poll.phase == .open
    return PollPanelModel(
      question: poll.question,
      countdown: open ? poll.countdown : nil,
      voteStatus: poll.voteStatus,
      resultsLabel: open ? nil : results,
      rows: poll.options.map { option in
        OptionRow(
          optionId: option.id,
          id: ElementIds.pollOption(option.id),
          countId: ElementIds.pollCount(option.id),
          label: option.label,
          buttonText: option.chosen ? "\(option.label). \(yourVote)" : option.label,
          countText: String(option.count),
          percentText: "\(option.percent)%",
          selectable: poll.selectable,
          chosen: option.chosen
        )
      },
      dismissText: open ? nil : dismiss
    )
  }
}
