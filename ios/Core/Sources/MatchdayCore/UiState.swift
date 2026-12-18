// What the screen shows, derived from state by pure functions (a port of
// android/core UiState.kt, itself a port of tv-web's view-model). The SwiftUI
// screen (phase 4B) only draws a UiState; every rule about what is visible
// lives here.

public struct PollOptionView: Sendable, Equatable {
  public var id: String
  public var label: String
  public var count: Int
  public var percent: Int
  /// The member's vote (sending, counted, or the one already on record).
  public var chosen: Bool

  public init(id: String, label: String, count: Int, percent: Int, chosen: Bool) {
    self.id = id
    self.label = label
    self.count = count
    self.percent = percent
    self.chosen = chosen
  }
}

public enum PollPanelPhase: Sendable, Equatable {
  case open, results
}

public struct PollView: Sendable, Equatable {
  public var id: String
  public var question: String
  public var phase: PollPanelPhase
  public var options: [PollOptionView]
  public var total: Int
  public var countdown: String
  public var voteStatus: String
  public var selectable: Bool

  public init(
    id: String,
    question: String,
    phase: PollPanelPhase,
    options: [PollOptionView],
    total: Int,
    countdown: String,
    voteStatus: String,
    selectable: Bool
  ) {
    self.id = id
    self.question = question
    self.phase = phase
    self.options = options
    self.total = total
    self.countdown = countdown
    self.voteStatus = voteStatus
    self.selectable = selectable
  }
}

public struct MatchView: Sendable, Equatable {
  public var homeName: String
  public var awayName: String
  public var homeShort: String
  public var awayShort: String
  public var homeScore: Int
  public var awayScore: Int
  public var clock: String
  public var period: String

  public init(
    homeName: String,
    awayName: String,
    homeShort: String,
    awayShort: String,
    homeScore: Int,
    awayScore: Int,
    clock: String,
    period: String
  ) {
    self.homeName = homeName
    self.awayName = awayName
    self.homeShort = homeShort
    self.awayShort = awayShort
    self.homeScore = homeScore
    self.awayScore = awayScore
    self.clock = clock
    self.period = period
  }
}

public let playerPlaying = "playing"
public let playerAd = "ad"

public struct UiState: Sendable, Equatable {
  public var connectionDown = true
  public var match: MatchView?
  /// `playerPlaying`, or `playerAd` while an ad break is active.
  public var playerState = playerPlaying
  public var adVisible = false
  public var poll: PollView?
  public var feed: [FeedItem] = []
  /// Shared element id of the element that should have focus (FocusPlan). Never empty.
  public var focus = FocusPlan.fallback
  /// Text of the polite announcer (goals, a poll opening).
  public var announcement = ""
  /// 1 (the classic overlay, the default) or 2 (overlay.v2 on): which overlay draws the ad cover and the poll.
  public var overlayVersion = 1

  /// Public so the app and its tests (other modules) can build a screen state.
  public init(
    connectionDown: Bool = true,
    match: MatchView? = nil,
    playerState: String = playerPlaying,
    adVisible: Bool = false,
    poll: PollView? = nil,
    feed: [FeedItem] = [],
    focus: String = FocusPlan.fallback,
    announcement: String = "",
    overlayVersion: Int = 1
  ) {
    self.connectionDown = connectionDown
    self.match = match
    self.playerState = playerState
    self.adVisible = adVisible
    self.poll = poll
    self.feed = feed
    self.focus = focus
    self.announcement = announcement
    self.overlayVersion = overlayVersion
  }
}

public struct ViewInput: Sendable, Equatable {
  public var game: GameState
  public var tallies: TallyState = [:]
  public var votes: [String: VoteStatus] = [:]
  public var dismissed: Set<String> = []
  public var liveStatus: ConnectionStatus = .connected
  public var voteStatus: ConnectionStatus = .connected
  public var serverNowMs: Int?
}

public func pollsEnabled(_ game: GameState) -> Bool { game.flags["polls.enabled"] != false }

/// The poll panel shows only when ALL hold: the poll is open (or closed and its
/// results not dismissed yet), no ad break is active (R-01), the kill switch
/// polls.enabled is not off (R-06), and the poll's configuration is known.
public func isPollPanelVisible(_ game: GameState, dismissed: Set<String>) -> Bool {
  guard let id = game.currentPollId, let runtime = game.polls[id] else { return false }
  if game.pollConfigs[id] == nil { return false }
  if game.adBreakActive || !pollsEnabled(game) { return false }
  if runtime.phase == .open { return true }
  return runtime.phase == .closed && !dismissed.contains(id)
}

private func chosenOption(_ status: VoteStatus?) -> String? {
  switch status {
  case .sending(let optionId, _)?, .voted(let optionId)?: optionId
  case .alreadyVoted(let optionId)?: optionId
  default: nil
  }
}

/// Math.round for a non-negative ratio: halves round up.
private func percent(_ count: Int, of total: Int) -> Int {
  total > 0 ? Int((Double(count) * 100.0 / Double(total) + 0.5).rounded(.down)) : 0
}

private func buildPoll(_ input: ViewInput) -> PollView? {
  let game = input.game
  guard isPollPanelVisible(game, dismissed: input.dismissed), let id = game.currentPollId,
    let config = game.pollConfigs[id], let runtime = game.polls[id]
  else { return nil }
  let tally = input.tallies[id]
  let total = tally?.total ?? 0
  let status = input.votes[id] ?? .idle
  let chosen = chosenOption(status)
  let open = runtime.phase == .open
  let label = { (optionId: String) in config.options.first { $0.id == optionId }?.label ?? optionId }
  return PollView(
    id: id,
    question: config.question,
    phase: open ? .open : .results,
    options: config.options.map { o in
      let count = tally?.counts[o.id] ?? 0
      return PollOptionView(
        id: o.id,
        label: o.label,
        count: count,
        percent: percent(count, of: total),
        chosen: chosen == o.id
      )
    },
    total: total,
    countdown: open ? formatCountdown(timeLeftMs(runtime.closesAtMs, input.serverNowMs)) : "Closed",
    voteStatus: voteStatusText(status, label: label),
    selectable: open
  )
}

/// v1, the classic overlay: the ad from the game, the poll panel from isPollPanelVisible.
private func overlayV1(_ input: ViewInput) -> OverlayParts {
  OverlayParts(
    playerState: input.game.adBreakActive ? playerAd : playerPlaying,
    adVisible: input.game.adBreakActive,
    poll: buildPoll(input)
  )
}

/// The screen for one state. Focus and the announcement are the store's: they
/// depend on history. The overlay version is read from the game's flags here,
/// on every state (R-06, R-07): a flag_change swaps the overlay on the next frame.
public func buildUiState(_ input: ViewInput) -> UiState {
  let game = input.game
  let version = overlayVersion(game.flags)
  let overlay = version == 2 ? overlayV2(input) : overlayV1(input)
  return UiState(
    connectionDown: input.liveStatus != .connected || input.voteStatus != .connected,
    match: game.match.map { m in
      MatchView(
        homeName: m.home.name,
        awayName: m.away.name,
        homeShort: m.home.shortName,
        awayShort: m.away.shortName,
        homeScore: m.score.home,
        awayScore: m.score.away,
        clock: formatMatchClock(matchClockMs(game, input.serverNowMs)),
        period: periodLabel(m.period)
      )
    },
    playerState: overlay.playerState,
    adVisible: overlay.adVisible,
    poll: overlay.poll,
    feed: game.feed,
    overlayVersion: version
  )
}
