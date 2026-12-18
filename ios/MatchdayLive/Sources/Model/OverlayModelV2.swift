import MatchdayCore

// Overlay v2's screen model (phase 7B, R-07, docs/adr/0015; port of
// android/app overlay/v2/OverlayModel.kt): the texts and ids of the
// connection notice, the ad cover and the poll card, from v2's own table and
// builder. ScreenModel uses it when the UiState says overlay v2; the model it
// gives must equal v1's (OverlayV2ModelTests).

/// Every text overlay v2 shows, in one table.
enum OverlayCopy {
  static let reconnecting = "Reconnecting..."
  static let adCover = "Ad break. The match is back soon."
  static let results = "Results"
  static let closeResults = "Close results"
  static let yourVote = "Your vote"
}

/// The overlay's share of the screen model.
struct OverlayModel: Equatable {
  let banner: String?
  let adOverlay: String?
  let poll: PollPanelModel?

  /// v2: the connection notice, and the one layer over the player (the ad cover over everything, R-01).
  init(v2 ui: UiState) {
    banner = ui.connectionDown ? OverlayCopy.reconnecting : nil
    if ui.adVisible {
      adOverlay = OverlayCopy.adCover
      poll = nil
    } else {
      adOverlay = nil
      poll = ui.poll.map(Self.card)
    }
  }

  private static func card(_ poll: PollView) -> PollPanelModel {
    let results = poll.phase == .results
    return PollPanelModel(
      question: poll.question,
      countdown: results ? nil : poll.countdown,
      voteStatus: poll.voteStatus,
      resultsLabel: results ? OverlayCopy.results : nil,
      rows: poll.options.map { choice($0, selectable: poll.selectable) },
      dismissText: results ? OverlayCopy.closeResults : nil
    )
  }

  /// One choice: its name is its visible text, with the vote marker when it is the member's (WCAG 2.5.3).
  private static func choice(_ option: PollOptionView, selectable: Bool) -> OptionRow {
    OptionRow(
      optionId: option.id,
      id: ElementIds.pollOption(option.id),
      countId: ElementIds.pollCount(option.id),
      label: option.label,
      buttonText: [option.label, option.chosen ? OverlayCopy.yourVote : nil].compactMap { $0 }.joined(separator: ". "),
      countText: "\(option.count)",
      percentText: "\(option.percent)%",
      selectable: selectable,
      chosen: option.chosen
    )
  }
}
