// Overlay v2 (phase 7B, R-07, docs/adr/0015; port of android/core
// OverlayV2.kt): the rewrite of what sits over the player - the ad cover, the
// poll card and the player-state text - behind the flag overlay.v2. v1
// (buildPoll and the ad fields in UiState.swift) stays the default and the
// kill switch.
//
// Not a copy of v1: one decision (`topLayer`) puts up exactly one layer, so
// the ad cover and the poll card can never be up together by construction;
// the poll card's rule (`pollCandidate`) knows nothing about the ad; rows are
// built by `pollRows`; the player-state text comes from one table
// (`playerStateText`). The screen it gives must equal v1's (OverlayV2Tests).

/// The flag that selects overlay v2 (a live-sim flag, test-plan/parity).
public let overlayV2Flag = "overlay.v2"

/// The overlay version for `flags`: 2 only when overlay.v2 is exactly true;
/// missing or false means v1 (a non-boolean value never reaches the flags,
/// Messages drops it). Called on every derivation, never cached (R-06).
public func overlayVersion(_ flags: [String: Bool]) -> Int { flags[overlayV2Flag] == true ? 2 : 1 }

/// What v2 puts over the player: exactly one layer, or none.
public enum OverlayLayer: Sendable, Equatable {
  case none
  case adCover
  case pollCard(PollView)
}

/// The ad cover goes over everything (R-01); then the poll card if there is one.
public func topLayer(adBreakActive: Bool, poll: PollView?) -> OverlayLayer {
  if adBreakActive { return .adCover }
  if let poll { return .pollCard(poll) }
  return .none
}

/// v2's player-state text for each layer: the ad cover means the ad is playing.
public let playerStateText: [Bool: String] = [true: playerAd, false: playerPlaying]

/// The overlay's share of a UiState.
struct OverlayParts {
  var playerState: String
  var adVisible: Bool
  var poll: PollView?
}

/// v2: the overlay's fields of the screen for `input`.
func overlayV2(_ input: ViewInput) -> OverlayParts {
  let candidate = pollCandidate(input)
  let layer = topLayer(adBreakActive: input.game.adBreakActive, poll: candidate)
  let adCover = layer == .adCover
  var card: PollView?
  if case .pollCard(let poll) = layer { card = poll }
  return OverlayParts(
    playerState: playerStateText[adCover] ?? playerPlaying,
    adVisible: adCover,
    poll: card
  )
}

/// The poll card v2 would show if nothing covered it: the current poll, its
/// configuration known, the polls kill switch not off (R-06), open - or closed
/// with its results not dismissed yet. Whether the ad covers it is
/// `topLayer`'s decision, not this one's.
private func pollCandidate(_ input: ViewInput) -> PollView? {
  let game = input.game
  guard let id = game.currentPollId, let runtime = game.polls[id], let config = game.pollConfigs[id] else {
    return nil
  }
  guard pollsEnabled(game) else { return nil }
  let open = runtime.phase == .open
  let resultsShowing = runtime.phase == .closed && !input.dismissed.contains(id)
  guard open || resultsShowing else { return nil }
  let status = input.votes[id] ?? .idle
  let tally = input.tallies[id]
  return PollView(
    id: id,
    question: config.question,
    phase: open ? .open : .results,
    options: pollRows(config, tally, chosen: memberChoice(status)),
    total: tally?.total ?? 0,
    countdown: open ? formatCountdown(timeLeftMs(runtime.closesAtMs, input.serverNowMs)) : "Closed",
    voteStatus: voteStatusText(status) { optionId in
      config.options.first { $0.id == optionId }?.label ?? optionId
    },
    selectable: open
  )
}

/// The option the member's vote is on, while sending, once counted, or already on record.
private func memberChoice(_ status: VoteStatus) -> String? {
  switch status {
  case .sending(let optionId, _), .voted(let optionId): optionId
  case .alreadyVoted(let optionId): optionId
  default: nil
  }
}

/// One row per configured option, in configuration order, with its share rounded half up.
private func pollRows(_ config: PollConfig, _ tally: PollTally?, chosen: String?) -> [PollOptionView] {
  let total = tally?.total ?? 0
  return config.options.map { option in
    let count = tally?.counts[option.id] ?? 0
    return PollOptionView(
      id: option.id,
      label: option.label,
      count: count,
      percent: total == 0 ? 0 : (200 * count + total) / (2 * total),
      chosen: option.id == chosen
    )
  }
}
